/**
 * NovelLens AI — Background Theme Music Engine (Web Audio API + optional custom MP3).
 * Syncs automatically with NovelLensTtsPlayer: fades in when reading starts,
 * fades out cleanly on pause/stop/chapter change.
 * Themes:
 * - 'review-chill': Warm Lo-fi Electric Piano (louder & clearer v1 progression)
 * - 'cinematic': Driving Thriller/Action Recap (heartbeat drums + ostinato + minor strings)
 * - 'ancient': Resonant Guzheng + Vibrato Bamboo Flute (pentatonic D major)
 * - 'custom': User-supplied loopable MP3/OGG URL
 */

(function initNovelLensTtsBgm() {
  if (window.NovelLensTtsBgm) return;

  let ctx = null;
  let masterGain = null;
  let compressor = null;
  let noiseBuffer = null;
  let loopTimer = null;
  let activeNodes = [];
  let customAudio = null;

  let theme = 'off'; // 'off' | 'review-chill' | 'cinematic' | 'ancient' | 'custom'
  let volume = 18; // 0..60 (default 18% sits gently under narrator)
  let fadeMultiplier = 1.0; // 0..1 used by Sleep Timer smooth fade-out
  let customUrl = '';
  let isPlaying = false;

  function computeGain() {
    const pct = Math.max(0, Math.min(60, Number(volume) || 0)) / 100;
    const mult = Math.max(0, Math.min(1, Number(fadeMultiplier)));
    return Math.max(0.0001, pct * 1.15 * mult);
  }

  function ensureAudio() {
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      ctx = new AudioCtx();
      masterGain = ctx.createGain();
      masterGain.gain.value = 0.0001;

      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.15;

      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      const len = Math.floor(ctx.sampleRate * 0.5);
      noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return true;
  }

  function trackNode(node) {
    activeNodes.push(node);
    node.onended = () => {
      activeNodes = activeNodes.filter((n) => n !== node);
    };
  }

  function stopSynthNodes() {
    if (loopTimer) {
      clearInterval(loopTimer);
      loopTimer = null;
    }
    for (const node of activeNodes) {
      try {
        node.stop?.();
        node.disconnect?.();
      } catch {
        // ignore
      }
    }
    activeNodes = [];
  }

  function stopCustomAudio() {
    if (customAudio) {
      try {
        customAudio.pause();
        customAudio.src = '';
      } catch {
        // ignore
      }
      customAudio = null;
    }
  }

  function playTone(
    freq,
    startTime,
    duration,
    {
      type = 'sine',
      gain = 0.25,
      attack = 0.03,
      release = 0.5,
      filterFreq = 2200,
      filterEnd = null,
      vibratoHz = 0,
      vibratoDepth = 0
    } = {}
  ) {
    if (!ctx || !masterGain) return;
    const osc = ctx.createOscillator();
    const filt = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    if (vibratoHz > 0 && vibratoDepth > 0) {
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.setValueAtTime(vibratoHz, startTime);
      lfoGain.gain.setValueAtTime(vibratoDepth, startTime);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfo.start(startTime);
      lfo.stop(startTime + duration + release + 0.05);
      trackNode(lfo);
    }

    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(filterFreq, startTime);
    if (filterEnd !== null) {
      filt.frequency.exponentialRampToValueAtTime(Math.max(80, filterEnd), startTime + duration + release);
    }

    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gain, startTime + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + Math.max(attack + 0.04, duration + release));

    osc.connect(filt);
    filt.connect(env);
    env.connect(masterGain);

    osc.start(startTime);
    osc.stop(startTime + duration + release + 0.05);
    trackNode(osc);
  }

  function playBrushHat(startTime, gain = 0.08, dur = 0.05) {
    if (!ctx || !noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(6500, startTime);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gain, startTime + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);
    src.connect(hp);
    hp.connect(env);
    env.connect(masterGain);
    src.start(startTime);
    src.stop(startTime + dur + 0.02);
    trackNode(src);
  }

  function playCinematicKick(startTime, gain = 0.55) {
    if (!ctx || !masterGain) return;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, startTime);
    osc.frequency.exponentialRampToValueAtTime(36, startTime + 0.22);
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gain, startTime + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.34);
    osc.connect(env);
    env.connect(masterGain);
    osc.start(startTime);
    osc.stop(startTime + 0.36);
    trackNode(osc);
  }

  // 1. REVIEW PHIM (Approved v1 warm Lo-fi Piano, boosted & clearer)
  function startReviewChill() {
    const chords = [
      [130.81, 261.63, 329.63, 392.0, 493.88], // Cmaj7
      [110.0, 220.0, 261.63, 329.63, 392.0],   // Am7
      [87.31, 174.61, 220.0, 261.63, 329.63],  // Fmaj7
      [98.0, 196.0, 246.94, 293.66, 329.63]    // G6
    ];
    let step = 0;
    const triggerBar = () => {
      const now = ctx.currentTime + 0.02;
      const notes = chords[step % chords.length];
      playTone(notes[0], now, 3.0, { type: 'sine', gain: 0.38, attack: 0.3, release: 1.0, filterFreq: 650 });
      notes.slice(1).forEach((f, idx) => {
        playTone(f, now + idx * 0.065, 1.9, {
          type: 'triangle',
          gain: 0.22,
          attack: 0.025,
          release: 1.25,
          filterFreq: 2100
        });
      });
      const top = notes[notes.length - 1];
      playTone(top * 2, now + 1.6, 0.75, {
        type: 'sine',
        gain: 0.12,
        attack: 0.03,
        release: 0.9,
        filterFreq: 2400
      });
      step++;
    };
    triggerBar();
    loopTimer = setInterval(triggerBar, 3200);
  }

  // 2. KỊCH TÍNH (Approved v2 Cinematic Thriller Recap)
  function startCinematic() {
    const bars = [
      { ost: [146.83, 146.83, 174.61, 164.81, 146.83, 146.83, 220.0, 196.0], chord: [293.66, 349.23, 440.0] },
      { ost: [116.54, 116.54, 146.83, 130.81, 116.54, 116.54, 174.61, 164.81], chord: [233.08, 293.66, 349.23] },
      { ost: [196.0, 196.0, 233.08, 220.0, 196.0, 196.0, 293.66, 261.63], chord: [293.66, 349.23, 392.0] },
      { ost: [110.0, 110.0, 138.59, 130.81, 110.0, 110.0, 164.81, 146.83], chord: [220.0, 277.18, 329.63] }
    ];
    const step = 0.26;
    let barIdx = 0;
    const scheduleBar = () => {
      const now = ctx.currentTime + 0.02;
      const bar = bars[barIdx % bars.length];
      playCinematicKick(now, 0.62);
      playCinematicKick(now + step * 3, 0.42);
      playCinematicKick(now + step * 4, 0.55);
      playCinematicKick(now + step * 6.5, 0.35);
      for (let i = 0; i < 8; i++) {
        playBrushHat(now + i * step, i % 2 === 0 ? 0.09 : 0.05, 0.045);
      }
      bar.ost.forEach((f, i) => {
        playTone(f, now + i * step, step * 0.65, {
          type: 'sawtooth',
          gain: 0.24,
          attack: 0.01,
          release: 0.09,
          filterFreq: 950,
          filterEnd: 320
        });
      });
      bar.chord.forEach((f) => {
        playTone(f, now, step * 6.5, {
          type: 'sawtooth',
          gain: 0.11,
          attack: 0.35,
          release: 0.6,
          filterFreq: 1350,
          filterEnd: 650
        });
      });
      barIdx++;
    };
    scheduleBar();
    loopTimer = setInterval(scheduleBar, step * 8 * 1000);
  }

  // 3. CỔ PHONG (Approved v2 Guzheng + Vibrato Bamboo Flute)
  function startAncient() {
    const guzhengPhrases = [
      [293.66, 369.99, 440.0, 587.33, 493.88, 440.0, 369.99, 329.63],
      [293.66, 329.63, 440.0, 493.88, 587.33, 659.25, 587.33, 440.0],
      [369.99, 440.0, 587.33, 739.99, 659.25, 587.33, 493.88, 440.0],
      [329.63, 369.99, 440.0, 493.88, 440.0, 369.99, 329.63, 293.66]
    ];
    const fluteNotes = [
      [587.33, 659.25],
      [739.99, 587.33],
      [880.0, 739.99],
      [659.25, 587.33]
    ];
    const step = 0.42;
    let barIdx = 0;
    const scheduleBar = () => {
      const now = ctx.currentTime + 0.02;
      const phrase = guzhengPhrases[barIdx % guzhengPhrases.length];
      const flute = fluteNotes[barIdx % fluteNotes.length];
      const root = barIdx % 2 === 0 ? 146.83 : 110.0;
      playTone(root, now, 2.2, {
        type: 'triangle',
        gain: 0.34,
        attack: 0.02,
        release: 1.4,
        filterFreq: 900,
        filterEnd: 260
      });
      playCinematicKick(now, 0.28);
      phrase.forEach((f, i) => {
        const t = now + i * step;
        playTone(f, t, 0.25, {
          type: 'sawtooth',
          gain: 0.28,
          attack: 0.005,
          release: 0.85,
          filterFreq: 3400,
          filterEnd: 650
        });
        playTone(f * 2, t, 0.12, {
          type: 'triangle',
          gain: 0.09,
          attack: 0.004,
          release: 0.35,
          filterFreq: 3800,
          filterEnd: 900
        });
      });
      playTone(flute[0], now + step * 0.5, step * 2.6, {
        type: 'sine',
        gain: 0.26,
        attack: 0.18,
        release: 0.6,
        filterFreq: 2600,
        vibratoHz: 5.5,
        vibratoDepth: 6
      });
      playTone(flute[1], now + step * 4.2, step * 2.8, {
        type: 'sine',
        gain: 0.24,
        attack: 0.18,
        release: 0.7,
        filterFreq: 2400,
        vibratoHz: 5.2,
        vibratoDepth: 5.5
      });
      barIdx++;
    };
    scheduleBar();
    loopTimer = setInterval(scheduleBar, step * 8 * 1000);
  }

  function startPlayback() {
    stopSynthNodes();
    stopCustomAudio();
    if (theme === 'off' || volume <= 0) {
      isPlaying = false;
      return;
    }

    if (theme === 'custom' && /^https?:\/\/.+/i.test(customUrl)) {
      try {
        const audio = new Audio(customUrl);
        audio.loop = true;
        audio.volume = Math.max(0, Math.min(1, (Number(volume) || 18) / 100));
        customAudio = audio;
        isPlaying = true;
        audio.play().catch(() => {});
      } catch {
        isPlaying = false;
      }
      return;
    }

    if (!ensureAudio()) return;
    isPlaying = true;
    masterGain.gain.cancelScheduledValues(ctx.currentTime);
    masterGain.gain.setTargetAtTime(computeGain(), ctx.currentTime, 0.2);

    if (theme === 'review-chill') startReviewChill();
    else if (theme === 'cinematic') startCinematic();
    else if (theme === 'ancient') startAncient();
  }

  function stopPlayback() {
    isPlaying = false;
    stopCustomAudio();
    if (ctx && masterGain) {
      try {
        masterGain.gain.cancelScheduledValues(ctx.currentTime);
        masterGain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.12);
      } catch {
        // ignore
      }
    }
    setTimeout(() => {
      if (!isPlaying) stopSynthNodes();
    }, 220);
  }

  window.NovelLensTtsBgm = {
    getState() {
      return { theme, volume, customUrl, playing: isPlaying };
    },

    configure({ theme: nextTheme, volume: nextVol, customUrl: nextUrl } = {}) {
      if (nextTheme !== undefined) theme = String(nextTheme || 'off');
      if (nextVol !== undefined && Number.isFinite(Number(nextVol))) {
        volume = Math.max(0, Math.min(60, Math.round(Number(nextVol))));
      }
      if (nextUrl !== undefined) customUrl = String(nextUrl || '').trim();
    },

    setTheme(nextTheme, shouldBePlaying = false) {
      theme = String(nextTheme || 'off');
      if (shouldBePlaying && theme !== 'off') {
        startPlayback();
      } else {
        stopPlayback();
      }
    },

    setVolume(nextVol) {
      volume = Math.max(0, Math.min(60, Math.round(Number(nextVol) || 0)));
      if (customAudio) {
        customAudio.volume = Math.max(0, Math.min(1, (volume / 100) * fadeMultiplier));
      }
      if (ctx && masterGain && isPlaying) {
        masterGain.gain.setTargetAtTime(computeGain(), ctx.currentTime, 0.05);
      }
    },

    setFadeMultiplier(factor = 1.0) {
      const num = Number(factor);
      fadeMultiplier = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 1.0;
      if (customAudio) {
        try {
          customAudio.volume = Math.max(0, Math.min(1, (volume / 100) * fadeMultiplier));
        } catch {
          // ignore
        }
      }
      if (ctx && masterGain && isPlaying) {
        try {
          masterGain.gain.setTargetAtTime(computeGain(), ctx.currentTime, 0.08);
        } catch {
          // ignore
        }
      }
    },

    start() {
      fadeMultiplier = 1.0;
      if (theme === 'off') return;
      startPlayback();
    },

    stop() {
      fadeMultiplier = 1.0;
      stopPlayback();
    }
  };
})();
