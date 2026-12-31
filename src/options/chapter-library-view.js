/**
 * NovelLens AI Phase 2 — Options Dashboard: Saved Chapter DB Library & Reader/Editor (#library).
 * Strictly unlocked for authenticated Members; lets users browse, search, filter, read offline,
 * edit translations (preserving overlay_data alignment), export .txt/.json, and delete chapters.
 */

import { ACTIONS } from '../shared/constants.js';
import {
  applyMangaRegionEdits,
  applyNovelParagraphEdits,
  buildChapterExportFilename,
  formatChapterAsJson,
  formatChapterAsTxt
} from '../shared/chapter-editor-utils.js';

const $ = (id) => document.getElementById(id);

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function downloadTextFile(filename, text, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function createChapterLibraryView(ctx) {
  let pageOffset = 0;
  const pageSize = 25;
  let searchTimer = null;
  let activeChapter = null; // Full chapter row currently opened in Reader/Editor modal
  const audioStatusMap = new Map(); // source_url -> { hasAudio, chunkCount, chapterKey, voice }

  async function downloadChapterAudioFromR2(chapter, audioInfo, btnEl, msgEl) {
    if (!chapter?.source_url && !audioInfo?.chapterKey) return;
    const origLabel = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '⏳ Đang tải...';
    }
    try {
      const res = await ctx.sendBg(ACTIONS.R2_AUDIO_CHAPTER_DOWNLOAD, {
        url: chapter.source_url || '',
        chapterKey: audioInfo?.chapterKey || ''
      });
      if (!res?.audioDataUrl) {
        throw new Error('Không nhận được dữ liệu âm thanh từ Cloud R2.');
      }
      const blob = await fetch(res.audioDataUrl).then((r) => r.blob());
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = buildChapterExportFilename(chapter, res.ext || 'mp3');
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
      const mb = (Number(res.bytes || blob.size || 0) / (1024 * 1024)).toFixed(2);
      if (msgEl) {
        ctx.setMsg(
          msgEl,
          `✓ Đã tải giọng đọc "${chapter.story_name} - Chap ${chapter.chapter}" (${res.chunkCount || audioInfo?.chunkCount || '?'} đoạn, ${mb} MB)!`,
          'ok'
        );
      }
    } catch (err) {
      if (msgEl) {
        ctx.setMsg(msgEl, err?.message || 'Lỗi khi tải giọng đọc.', 'error');
      }
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origLabel;
      }
    }
  }

  let videoExportBusy = false;

  function splitTextForOnDemandTts(rawText, maxChars = 460) {
    const clean = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!clean) return [];
    const paras = clean.split(/\n+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const chunks = [];
    let buf = '';
    for (const p of paras) {
      const sents = p.match(/[^.!?…]+(?:[.!?…]+["”'’)\]]*|$)/g) || [p];
      for (const s of sents) {
        const t = s.trim();
        if (!t) continue;
        if (buf && buf.length + 1 + t.length > maxChars) {
          chunks.push(buf);
          buf = t;
        } else {
          buf = buf ? `${buf} ${t}` : t;
        }
      }
    }
    if (buf) chunks.push(buf);
    return chunks;
  }

  function dataUrlToBytes(dataUrl) {
    const str = String(dataUrl || '');
    const comma = str.indexOf(',');
    if (comma < 0) return new Uint8Array(0);
    const bin = atob(str.slice(comma + 1));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function synthesizeChapterAudioOnDemand(fullChap, cleanText, btnEl, msgEl) {
    const chunks = splitTextForOnDemandTts(cleanText, 460);
    if (chunks.length === 0) throw new Error('Nội dung chương trống, không thể tạo giọng đọc.');
    const userId = ctx.getState()?.auth?.user?.id || 0;
    const cleanUrl = String(fullChap.source_url || '').split('#')[0].trim();
    const voice = 'vieneu:Ngọc Huyền';
    const chapterKey = userId && cleanUrl ? `user_${userId}::${cleanUrl}::${voice}` : '';

    const byteArrays = [];
    const chunksBase64 = [];
    let totalBytes = 0;
    let mime = 'audio/mpeg';

    for (let i = 0; i < chunks.length; i++) {
      if (btnEl) btnEl.textContent = `⏳ ${i + 1}/${chunks.length}`;
      if (msgEl) {
        ctx.setMsg(
          msgEl,
          `⏳ Chương chưa có sẵn trên R2 — đang tạo giọng VieNeu (${i + 1}/${chunks.length}) cho "${fullChap.story_name} - Chap ${fullChap.chapter}"...`
        );
      }
      const res = await ctx.sendBg(ACTIONS.TTS_SYNTHESIZE, {
        text: chunks[i],
        voice,
        rate: 1.0,
        pitch: 0
      });
      if (!res?.audioDataUrl) {
        throw new Error('Không tạo được giọng đọc từ VieNeu GPU (hãy kiểm tra server VieNeu).');
      }
      if (i === 0) {
        const m = String(res.audioDataUrl).match(/^data:(audio\/[^;]+);/i);
        if (m) mime = m[1];
      }
      const comma = String(res.audioDataUrl).indexOf(',');
      if (comma >= 0) chunksBase64.push(String(res.audioDataUrl).slice(comma + 1));
      const bytes = dataUrlToBytes(res.audioDataUrl);
      if (bytes.byteLength > 0) {
        byteArrays.push(bytes);
        totalBytes += bytes.byteLength;
      }
      if (chapterKey) {
        ctx.sendBg(ACTIONS.R2_PUT_AUDIO_CHUNK, { chapterKey, chunkIndex: i, audioDataUrl: res.audioDataUrl }).catch(() => {});
      }
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const arr of byteArrays) {
      merged.set(arr, offset);
      offset += arr.byteLength;
    }
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < merged.length; i += step) {
      binary += String.fromCharCode(...merged.subarray(i, i + step));
    }
    return {
      audioDataUrl: `data:${mime};base64,${btoa(binary)}`,
      chunksBase64,
      chunkTexts: chunks,
      audioMime: mime,
      chunkCount: chunks.length
    };
  }

  async function exportChapterVideoFromR2(chapterSummary, audioInfo, btnEl, msgEl) {
    const exporter = window.NovelLensTtsVideoExporter;
    if (!exporter?.exportVideoFromAudioDataUrl) {
      if (msgEl) ctx.setMsg(msgEl, 'Trình xuất video chưa sẵn sàng.', 'error');
      return;
    }
    if (videoExportBusy) {
      if (msgEl) ctx.setMsg(msgEl, 'Đang xuất một video khác — vui lòng đợi xong rồi chọn chương tiếp theo!', 'error');
      return;
    }
    videoExportBusy = true;
    const origLabel = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '⏳ Tải dữ liệu...';
    }
    try {
      if (msgEl) {
        ctx.setMsg(msgEl, `⏳ Đang lấy nội dung & kiểm tra giọng đọc R2 của "${chapterSummary.story_name} - Chap ${chapterSummary.chapter}"...`);
      }
      // 1. Fetch full clean chapter text from DB
      const chapRes = chapterSummary.content
        ? { chapter: chapterSummary }
        : await ctx.sendBg(ACTIONS.DB_GET_CHAPTER, { id: chapterSummary.id });
      const fullChap = chapRes?.chapter || chapterSummary;
      const overlayParas = Array.isArray(fullChap?.overlay_data?.paragraphs)
        ? fullChap.overlay_data.paragraphs.map((p) => p?.translated || '').filter(Boolean)
        : [];
      const cleanText = overlayParas.length > 0 ? overlayParas.join('\n') : String(fullChap?.content || '');
      const title = `${fullChap.story_name} — Chap ${fullChap.chapter}`;
      const filename = buildChapterExportFilename(fullChap, 'webm');

      // 2. Fast Path: try server-side FFmpeg render (~10-20s for a full chapter -> crisp .mp4!)
      let audioDataUrl = '';
      let ffmpegFailReason = '';
      if (audioInfo?.hasAudio || fullChap.source_url) {
        if (btnEl) btnEl.textContent = '⚡ FFmpeg...';
        if (msgEl) {
          ctx.setMsg(msgEl, `⚡ Đang render siêu tốc bằng FFmpeg (MP4) cho "${title}"...`);
        }
        try {
          const fastRes = await ctx.sendBg(ACTIONS.FAST_VIDEO_RENDER, {
            title,
            text: cleanText,
            sourceUrl: fullChap.source_url || '',
            chapterKey: audioInfo?.chapterKey || '',
            playbackRate: 1.15
          });
          if (fastRes?.videoDataUrl) {
            const mp4Bytes = dataUrlToBytes(fastRes.videoDataUrl);
            const blob = new Blob([mp4Bytes], { type: 'video/mp4' });
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = buildChapterExportFilename(fullChap, 'mp4');
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
            const mb = ((fastRes.bytes || blob.size || 0) / (1024 * 1024)).toFixed(2);
            const secRender = fastRes.renderMs ? `${(fastRes.renderMs / 1000).toFixed(1)}s` : 'siêu nhanh';
            if (msgEl) {
              ctx.setMsg(
                msgEl,
                `⚡ Đã xuất xong video MP4 "${title}" (${mb} MB, dài ${fastRes.durationSec || 0}s — render trong ${secRender})!`,
                'ok'
              );
            }
            return;
          }
        } catch (fastErr) {
          ffmpegFailReason = fastErr?.message || 'lỗi';
          // Chapter not on R2 yet or FFmpeg worker busy -> fall through cleanly
          if (msgEl && audioInfo?.hasAudio) {
            ctx.setMsg(msgEl, `⚠️ FFmpeg server chưa phản hồi (${ffmpegFailReason}), đang thử phương án dự phòng...`);
          }
        }
      }

      // 3. Download cached audio from R2 (or synthesize on-demand if not cached yet)
      if (fullChap.source_url || audioInfo?.chapterKey) {
        try {
          const audioRes = await ctx.sendBg(ACTIONS.R2_AUDIO_CHAPTER_DOWNLOAD, {
            url: fullChap.source_url || '',
            chapterKey: audioInfo?.chapterKey || ''
          });
          if (audioRes?.audioDataUrl) audioDataUrl = audioRes.audioDataUrl;
        } catch {
          // Not cached on R2 yet -> fall through to on-demand synthesis
        }
      }

      let synthChunksBase64 = null;
      let synthChunkTexts = null;
      let synthAudioMime = 'audio/mpeg';
      if (!audioDataUrl) {
        // On-demand GPU synthesis requires RTX 3050: verify no other tab is actively reading so we never choke live playback!
        try {
          await ctx.sendBg(ACTIONS.TTS_LOCK_CLAIM, { title, url: fullChap.source_url || '' });
        } catch {
          throw new Error(
            '🎬 Chương này chưa có sẵn giọng đọc trên R2 nên cần dùng GPU RTX 3050 để tạo giọng. Tab khác đang đọc truyện — hãy tạm dừng tab kia (hoặc chọn chương đã có nút 🔊 MP3) để xuất Video không làm nghẽn giọng!'
          );
        }
        try {
          const synth = await synthesizeChapterAudioOnDemand(fullChap, cleanText, btnEl, msgEl);
          audioDataUrl = synth.audioDataUrl;
          synthChunksBase64 = synth.chunksBase64 || null;
          synthChunkTexts = synth.chunkTexts || null;
          synthAudioMime = synth.audioMime || 'audio/mpeg';
        } finally {
          ctx.sendBg(ACTIONS.TTS_LOCK_RELEASE, {}).catch(() => {});
        }
      }

      // 4. Try FFmpeg fast render again with the freshly synthesized chunks (exact per-chunk sync!) before falling back to browser MediaRecorder!
      try {
        if (btnEl) btnEl.textContent = '⚡ FFmpeg...';
        if (msgEl) ctx.setMsg(msgEl, `⚡ Đang render siêu tốc bằng FFmpeg (MP4) cho "${title}"...`);
        const fastRes = await ctx.sendBg(ACTIONS.FAST_VIDEO_RENDER, {
          title,
          text: cleanText,
          audioDataUrl: synthChunksBase64 ? '' : audioDataUrl,
          chunksBase64: synthChunksBase64 || undefined,
          chunkTexts: synthChunkTexts || undefined,
          audioMime: synthAudioMime,
          playbackRate: 1.15
        });
        if (fastRes?.videoDataUrl) {
          const mp4Bytes = dataUrlToBytes(fastRes.videoDataUrl);
          const blob = new Blob([mp4Bytes], { type: 'video/mp4' });
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = buildChapterExportFilename(fullChap, 'mp4');
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
          const mb = ((fastRes.bytes || blob.size || 0) / (1024 * 1024)).toFixed(2);
          const secRender = fastRes.renderMs ? `${(fastRes.renderMs / 1000).toFixed(1)}s` : 'siêu nhanh';
          if (msgEl) {
            ctx.setMsg(
              msgEl,
              `⚡ Đã xuất xong video MP4 "${title}" (${mb} MB, dài ${fastRes.durationSec || 0}s — render trong ${secRender})!`,
              'ok'
            );
          }
          return;
        }
      } catch (fastErr) {
        ffmpegFailReason = fastErr?.message || ffmpegFailReason || 'lỗi';
        if (msgEl) {
          ctx.setMsg(msgEl, `⚠️ FFmpeg server bận (${ffmpegFailReason}), chuyển sang xuất trực tiếp trên trình duyệt...`);
        }
      }

      const fallbackTag = ffmpegFailReason ? ` [Dự phòng trình duyệt — FFmpeg: ${ffmpegFailReason}]` : '';
      const res = await exporter.exportVideoFromAudioDataUrl({
        audioDataUrl,
        title,
        filename,
        text: cleanText,
        playbackRate: 1.15,
        onProgress: (pct) => {
          if (btnEl) btnEl.textContent = `🎬 ${pct}%`;
          if (msgEl) {
            ctx.setMsg(msgEl, `🎬 Đang xuất video "${title}" (${pct}%)${fallbackTag}`);
          }
        }
      });
      if (!res?.ok) {
        throw new Error(res?.error || 'Không xuất được video.');
      }
      const mb = ((res.bytes || 0) / (1024 * 1024)).toFixed(2);
      if (msgEl) {
        ctx.setMsg(msgEl, `✓ Đã xuất xong video "${title}" (${mb} MB, ${res.durationSec || 0}s .webm)!`, 'ok');
      }
    } catch (err) {
      if (msgEl) ctx.setMsg(msgEl, err?.message || 'Lỗi xuất video.', 'error');
    } finally {
      videoExportBusy = false;
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origLabel;
      }
    }
  }
  let editorMode = 'structured'; // 'structured' | 'plain'

  function isLoggedIn() {
    return Boolean(ctx.getState()?.auth?.loggedIn);
  }

  function renderGuestGate() {
    const loggedIn = isLoggedIn();
    $('libraryGuestGate')?.classList.toggle('hidden', loggedIn);
    $('libraryMemberContent')?.classList.toggle('hidden', !loggedIn);
  }

  async function loadStats() {
    try {
      const info = await ctx.sendBg(ACTIONS.DB_TEST_CONNECTION, {});
      const c = info?.counts || {};
      const q = info?.quota || {};
      const auth = ctx.getState()?.auth;
      const role = String(auth?.user?.role || '').toLowerCase();
      const isAdminUnlimited = Boolean(
        (q.adminBypass && (auth?.isAdmin || role === 'admin' || role === 'super_admin')) ||
          auth?.user?.plan_code === 'unlimited'
      );
      const usedStories = Number(q.usedStories ?? c.stories ?? 0);
      const usedChapters = Number(q.usedChapters ?? c.chapters ?? 0);
      const maxStories = Number(q.maxStories ?? 5);
      const maxChapters = Number(q.maxChapters ?? 150);
      const retentionDays = Number(q.retentionDays ?? 10);

      if ($('libStatStories')) {
        $('libStatStories').textContent =
          isAdminUnlimited || maxStories <= 0 ? `${usedStories} / ∞` : `${usedStories} / ${maxStories}`;
      }
      if ($('libStatTotal')) {
        $('libStatTotal').textContent =
          isAdminUnlimited || maxChapters <= 0 ? `${usedChapters} / ∞` : `${usedChapters} / ${maxChapters}`;
      }
      if ($('libStatSplit')) {
        $('libStatSplit').textContent = `${c.manga || 0} / ${c.novel || 0}`;
      }
      if ($('libStatRetention')) {
        $('libStatRetention').textContent = retentionDays > 0 ? `${retentionDays} ngày` : 'Vĩnh viễn';
      }

      const banner = $('libraryQuotaBanner');
      if (banner) {
        if (isAdminUnlimited) {
          const titleRole = auth?.isSuperAdmin || role === 'super_admin' ? 'Super Admin' : 'Admin';
          ctx.setMsg(
            banner,
            `👑 Tài khoản ${titleRole} (Toàn quyền): Không giới hạn số tên truyện & chapter trong DB (lịch tự dọn mặc định: ${
              retentionDays > 0 ? `${retentionDays} ngày` : 'tắt'
            }).`,
            'ok'
          );
        } else if (
          (maxStories > 0 && usedStories >= maxStories) ||
          (maxChapters > 0 && usedChapters >= maxChapters)
        ) {
          ctx.setMsg(
            banner,
            `⚠️ Đã chạm hạn mức gói Tiêu chuẩn (${usedStories}/${maxStories} tên truyện, ${usedChapters}/${maxChapters} chapter, tự dọn sau ${retentionDays} ngày). Xóa bớt dữ liệu cũ hoặc nâng cấp gói Không giới hạn.`,
            'error'
          );
        } else {
          ctx.setMsg(
            banner,
            `📊 Gói Tiêu chuẩn: tối đa ${maxStories} tên truyện & ${maxChapters} chapter • Tự động dọn chapter cũ sau ${retentionDays} ngày (gói nâng cấp sẽ mở khóa Không giới hạn).`
          );
        }
      }
    } catch {
      // Handled by main table error banner
    }
  }

  async function loadTable() {
    const tbody = $('libraryTableBody');
    const pager = $('libraryPagination');
    if (!tbody) return;
    tbody.textContent = '';

    const storyType = $('libTypeFilter')?.value || '';
    const storyName = $('libSearchInput')?.value.trim() || '';
    const website = $('libWebsiteInput')?.value.trim() || '';
    const sort = $('libSortSelect')?.value || 'saved_desc';

    const res = await ctx.sendBg(ACTIONS.DB_LIST_CHAPTERS, {
      storyType,
      storyName,
      website,
      sort,
      limit: pageSize,
      offset: pageOffset
    });

    const rows = Array.isArray(res?.chapters) ? res.chapters : [];
    const total = Number(res?.total ?? rows.length);

    if (rows.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'muted text-center';
      td.textContent = 'Chưa có chapter nào trong MySQL DB khớp bộ lọc hiện tại.';
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      const pendingAudioRows = [];
      for (const ch of rows) {
        const tr = document.createElement('tr');

        const tdStory = document.createElement('td');
        const strong = document.createElement('strong');
        strong.textContent = ch.story_name;
        const preview = document.createElement('div');
        preview.className = 'muted tiny preview-line';
        preview.textContent = (ch.content_preview || '').replace(/\s+/g, ' ').slice(0, 110);
        tdStory.append(strong, preview);

        const tdType = document.createElement('td');
        const pill = document.createElement('span');
        pill.className = `type-pill ${ch.story_type}`;
        pill.textContent = ch.story_type === 'manga' ? 'Truyện tranh' : 'Truyện chữ';
        tdType.appendChild(pill);

        const tdChap = document.createElement('td');
        tdChap.textContent = `Chap ${ch.chapter}`;

        const tdWeb = document.createElement('td');
        tdWeb.className = 'muted small';
        tdWeb.textContent = ch.website;

        const tdDate = document.createElement('td');
        tdDate.className = 'muted small';
        tdDate.textContent = formatDateTime(ch.updated_at || ch.saved_at);

        const tdAct = document.createElement('td');
        const actWrap = document.createElement('div');
        actWrap.className = 'row';

        const viewBtn = document.createElement('button');
        viewBtn.type = 'button';
        viewBtn.className = 'btn btn-accent btn-sm';
        viewBtn.textContent = 'Đọc / Sửa';
        viewBtn.addEventListener('click', () => openChapterModal(ch.id));
        actWrap.appendChild(viewBtn);

        if (ch.story_type === 'novel') {
          const audioBtn = document.createElement('button');
          audioBtn.type = 'button';
          audioBtn.className = 'btn btn-ghost btn-sm hidden';
          audioBtn.textContent = '🔊 MP3';
          audioBtn.addEventListener('click', () => {
            const info = audioStatusMap.get(ch.source_url);
            downloadChapterAudioFromR2(ch, info, audioBtn, $('libraryMsg'));
          });

          const videoBtn = document.createElement('button');
          videoBtn.type = 'button';
          videoBtn.className = 'btn btn-ghost btn-sm';
          videoBtn.textContent = '🎬 Video';
          videoBtn.title = 'Xuất video Audiobook trang sách nét 1080p (.mp4 siêu tốc)';
          videoBtn.addEventListener('click', () => {
            const info = ch.source_url ? audioStatusMap.get(ch.source_url) : null;
            exportChapterVideoFromR2(ch, info, videoBtn, $('libraryMsg'));
          });

          actWrap.append(audioBtn, videoBtn);
          if (ch.source_url) {
            pendingAudioRows.push({ ch, audioBtn, videoBtn });
          }
        }

        if (ch.source_url) {
          const link = document.createElement('a');
          link.href = ch.source_url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.className = 'btn btn-ghost btn-sm';
          link.textContent = 'Web ↗';
          actWrap.appendChild(link);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = 'Xóa';
        delBtn.addEventListener('click', async () => {
          if (!confirm(`Xóa "${ch.story_name} - Chap ${ch.chapter}" khỏi MySQL DB?`)) return;
          try {
            await ctx.sendBg(ACTIONS.DB_DELETE_CHAPTER, { id: ch.id });
            await refresh();
          } catch (err) {
            ctx.setMsg($('libraryMsg'), err.message, 'error');
          }
        });
        actWrap.appendChild(delBtn);

        tdAct.appendChild(actWrap);
        tr.append(tdStory, tdType, tdChap, tdWeb, tdDate, tdAct);
        tbody.appendChild(tr);
      }

      // Async batch check Cloudflare R2 audio availability for all visible novel rows (non-blocking)
      if (pendingAudioRows.length > 0) {
        const urls = pendingAudioRows.map((r) => r.ch.source_url);
        ctx
          .sendBg(ACTIONS.R2_AUDIO_CHAPTER_STATUS, { urls })
          .then((statusRes) => {
            const statuses = statusRes?.statuses || {};
            for (const { ch, audioBtn, videoBtn } of pendingAudioRows) {
              const info = statuses[ch.source_url];
              if (info?.hasAudio) {
                audioStatusMap.set(ch.source_url, info);
                const voiceNote = info.voice ? ` • ${info.voice.replace(/^vieneu:/i, '')}` : '';
                audioBtn.classList.remove('hidden');
                audioBtn.title = `Tải giọng đọc MP3 đã lưu (${info.chunkCount} đoạn${voiceNote})`;
                videoBtn.classList.remove('btn-ghost');
                videoBtn.classList.add('btn-accent');
                videoBtn.title = `Đã có giọng đọc R2 (${info.chunkCount} đoạn${voiceNote}) — bấm xuất Video ngay!`;
              }
            }
          })
          .catch(() => {});
      }
    }

    if (pager) {
      pager.textContent = '';
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const curPage = Math.floor(pageOffset / pageSize) + 1;

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'btn btn-ghost btn-sm';
      prevBtn.textContent = '← Trước';
      prevBtn.disabled = pageOffset <= 0;
      prevBtn.addEventListener('click', () => {
        pageOffset = Math.max(0, pageOffset - pageSize);
        refresh();
      });

      const info = document.createElement('span');
      info.className = 'muted small';
      info.textContent = `Trang ${curPage} / ${totalPages} (${total} chapter)`;

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'btn btn-ghost btn-sm';
      nextBtn.textContent = 'Sau →';
      nextBtn.disabled = pageOffset + pageSize >= total;
      nextBtn.addEventListener('click', () => {
        pageOffset += pageSize;
        refresh();
      });

      pager.append(prevBtn, info, nextBtn);
    }
  }

  function renderModalBody() {
    const body = $('chapterModalBody');
    if (!body || !activeChapter) return;
    body.textContent = '';

    const overlay = activeChapter.overlay_data;
    const hasNovelStruct = activeChapter.story_type === 'novel' && Array.isArray(overlay?.paragraphs) && overlay.paragraphs.length > 0;
    const hasMangaStruct = activeChapter.story_type === 'manga' && Array.isArray(overlay?.images) && overlay.images.length > 0;

    $('btnModalModeStructured')?.classList.toggle('hidden', !hasNovelStruct && !hasMangaStruct);
    if (!hasNovelStruct && !hasMangaStruct) {
      editorMode = 'plain';
    }
    $('btnModalModeStructured')?.classList.toggle('active', editorMode === 'structured');
    $('btnModalModePlain')?.classList.toggle('active', editorMode === 'plain');

    if (editorMode === 'plain') {
      const ta = document.createElement('textarea');
      ta.id = 'chapterPlainTextarea';
      ta.className = 'chapter-plain-editor';
      ta.value = activeChapter.content || '';
      body.appendChild(ta);
      return;
    }

    if (hasNovelStruct) {
      const hint = document.createElement('p');
      hint.className = 'muted small mb-8';
      hint.textContent = `Chỉnh sửa trực tiếp từng đoạn văn (${overlay.paragraphs.length} đoạn). Mã băm đoạn gốc được giữ nguyên để đắp chuẩn lên trang web gốc.`;
      body.appendChild(hint);

      overlay.paragraphs.forEach((p, idx) => {
        const wrap = document.createElement('div');
        wrap.className = 'edit-block';
        const lbl = document.createElement('label');
        lbl.className = 'muted tiny';
        lbl.textContent = `Đoạn #${idx + 1}`;
        const ta = document.createElement('textarea');
        ta.className = 'novel-para-input';
        ta.dataset.paraIdx = String(idx);
        ta.rows = Math.max(2, Math.min(6, Math.ceil((p.translated || '').length / 95)));
        ta.value = p.translated || '';
        wrap.append(lbl, ta);
        body.appendChild(wrap);
      });
      return;
    }

    if (hasMangaStruct) {
      const hint = document.createElement('p');
      hint.className = 'muted small mb-8';
      hint.textContent = `Chỉnh sửa lời thoại từng khung chữ theo ảnh (${overlay.images.length} ảnh). Tọa độ khung box_2d được bảo toàn 100%.`;
      body.appendChild(hint);

      overlay.images.forEach((img, imgIdx) => {
        const regs = Array.isArray(img.regions) ? img.regions : [];
        if (regs.length === 0) return;

        const group = document.createElement('div');
        group.className = 'manga-edit-group';
        const gTitle = document.createElement('div');
        gTitle.className = 'manga-edit-group-title';
        gTitle.textContent = `🖼️ Ảnh ${imgIdx + 1} (${regs.length} khung chữ)`;
        group.appendChild(gTitle);

        regs.forEach((reg, regIdx) => {
          const row = document.createElement('div');
          row.className = 'edit-block';
          const lbl = document.createElement('label');
          lbl.className = 'muted tiny';
          const kind = reg.kind || 'speech';
          lbl.textContent = `[${kind}]${reg.originalText ? ` Gốc: ${reg.originalText}` : ''}`;
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'manga-region-input';
          inp.dataset.regionKey = `${imgIdx}:${regIdx}`;
          inp.value = reg.translatedText || '';
          row.append(lbl, inp);
          group.appendChild(row);
        });
        body.appendChild(group);
      });
    }
  }

  async function openChapterModal(chapterId) {
    if (!isLoggedIn()) {
      ctx.navigateTo('account');
      return;
    }
    $('chapterModal')?.classList.remove('hidden');
    ctx.setMsg($('chapterModalMsg'), 'Đang tải nội dung chi tiết từ MySQL DB...');
    $('chapterModalBody').textContent = '';

    try {
      const res = await ctx.sendBg(ACTIONS.DB_GET_CHAPTER, { id: chapterId });
      activeChapter = res?.chapter || null;
      if (!activeChapter) throw new Error('Không tìm thấy dữ liệu chapter.');

      $('chapterModalTitle').textContent = `${activeChapter.story_name} — Chap ${activeChapter.chapter}`;
      $('chapterModalMeta').textContent =
        `${activeChapter.story_type === 'manga' ? 'Truyện tranh' : 'Truyện chữ'} • ${activeChapter.website} • Cập nhật: ${formatDateTime(
          activeChapter.updated_at || activeChapter.saved_at
        )}`;

      const srcLink = $('btnModalOpenSource');
      if (srcLink) {
        if (activeChapter.source_url) {
          srcLink.href = activeChapter.source_url;
          srcLink.classList.remove('hidden');
        } else {
          srcLink.classList.add('hidden');
        }
      }

      const modalAudioBtn = $('btnModalDownloadAudio');
      const modalVideoBtn = $('btnModalExportVideo');
      if (modalAudioBtn) modalAudioBtn.classList.add('hidden');
      if (modalVideoBtn) {
        modalVideoBtn.classList.toggle('hidden', activeChapter.story_type !== 'novel');
        modalVideoBtn.textContent = '🎬 Xuất Video';
      }
      if (modalAudioBtn && activeChapter.story_type === 'novel' && activeChapter.source_url) {
        const showModalAudio = (info) => {
          if (!activeChapter || !info?.hasAudio) return;
          modalAudioBtn.classList.remove('hidden');
          modalAudioBtn.textContent = `🔊 Tải MP3 (${info.chunkCount} đoạn)`;
        };
        const cached = audioStatusMap.get(activeChapter.source_url);
        if (cached?.hasAudio) {
          showModalAudio(cached);
        } else {
          const urlToCheck = activeChapter.source_url;
          ctx
            .sendBg(ACTIONS.R2_AUDIO_CHAPTER_STATUS, { urls: [urlToCheck] })
            .then((statusRes) => {
              const info = statusRes?.statuses?.[urlToCheck];
              if (info?.hasAudio) {
                audioStatusMap.set(urlToCheck, info);
                if (activeChapter?.source_url === urlToCheck) showModalAudio(info);
              }
            })
            .catch(() => {});
        }
      }

      editorMode = activeChapter.overlay_data ? 'structured' : 'plain';
      ctx.setMsg($('chapterModalMsg'), '');
      renderModalBody();
    } catch (err) {
      ctx.setMsg($('chapterModalMsg'), err.message, 'error');
    }
  }

  function closeModal() {
    $('chapterModal')?.classList.add('hidden');
    activeChapter = null;
  }

  async function saveModalEdits() {
    if (!activeChapter) return;
    ctx.setMsg($('chapterModalMsg'), 'Đang lưu bản chỉnh sửa vào MySQL DB...');

    let nextContent = activeChapter.content || '';
    let nextOverlay = activeChapter.overlay_data ?? null;

    if (editorMode === 'plain') {
      nextContent = $('chapterPlainTextarea')?.value.trim() || '';
      if (!nextContent) {
        ctx.setMsg($('chapterModalMsg'), 'Nội dung không được để trống.', 'error');
        return;
      }
      // If editing raw text on a chapter that had structured paragraphs, keep plain content clean (overlay_data null -> fallback works seamlessly)
      if (activeChapter.story_type === 'novel' && nextOverlay?.paragraphs) {
        nextOverlay = null;
      }
    } else if (activeChapter.story_type === 'novel' && Array.isArray(activeChapter.overlay_data?.paragraphs)) {
      const texts = Array.from(document.querySelectorAll('.novel-para-input')).map((el) => el.value);
      const built = applyNovelParagraphEdits(activeChapter.overlay_data, texts);
      nextContent = built.content;
      nextOverlay = built.overlayData;
    } else if (activeChapter.story_type === 'manga' && Array.isArray(activeChapter.overlay_data?.images)) {
      const editsByKey = {};
      document.querySelectorAll('.manga-region-input').forEach((el) => {
        editsByKey[el.dataset.regionKey] = el.value;
      });
      const built = applyMangaRegionEdits(activeChapter.overlay_data, editsByKey);
      nextContent = built.content;
      nextOverlay = built.overlayData;
    }

    try {
      const res = await ctx.sendBg(ACTIONS.DB_UPDATE_CHAPTER, {
        id: activeChapter.id,
        content: nextContent,
        overlayData: nextOverlay
      });
      activeChapter = res?.chapter || { ...activeChapter, content: nextContent, overlay_data: nextOverlay };
      ctx.setMsg(
        $('chapterModalMsg'),
        '✓ Đã lưu bản dịch chỉnh sửa vào MySQL DB! Lần sau mở lại web gốc sẽ đắp đúng bản này.',
        'ok'
      );
      await loadTable();
    } catch (err) {
      ctx.setMsg($('chapterModalMsg'), err.message, 'error');
    }
  }

  async function refresh() {
    renderGuestGate();
    if (!isLoggedIn()) return;
    ctx.setMsg($('libraryMsg'), '');
    try {
      await Promise.all([loadStats(), loadTable()]);
    } catch (err) {
      ctx.setMsg($('libraryMsg'), err.message, 'error');
    }
  }

  function wire() {
    $('btnLibraryGoLogin')?.addEventListener('click', () => ctx.navigateTo('account'));
    $('btnRefreshLibrary')?.addEventListener('click', () => refresh());

    const triggerFilter = () => {
      pageOffset = 0;
      refresh();
    };
    $('libTypeFilter')?.addEventListener('change', triggerFilter);
    $('libSortSelect')?.addEventListener('change', triggerFilter);
    $('libSearchInput')?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(triggerFilter, 300);
    });
    $('libWebsiteInput')?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(triggerFilter, 300);
    });

    $('btnCloseChapterModal')?.addEventListener('click', closeModal);
    $('chapterModal')?.addEventListener('click', (e) => {
      if (e.target === $('chapterModal')) closeModal();
    });

    $('btnModalModeStructured')?.addEventListener('click', () => {
      editorMode = 'structured';
      renderModalBody();
    });
    $('btnModalModePlain')?.addEventListener('click', () => {
      editorMode = 'plain';
      renderModalBody();
    });

    $('btnModalSaveChapter')?.addEventListener('click', saveModalEdits);

    $('btnModalDownloadAudio')?.addEventListener('click', () => {
      if (!activeChapter) return;
      const info = audioStatusMap.get(activeChapter.source_url);
      downloadChapterAudioFromR2(activeChapter, info, $('btnModalDownloadAudio'), $('chapterModalMsg'));
    });

    $('btnModalExportVideo')?.addEventListener('click', () => {
      if (!activeChapter) return;
      const info = audioStatusMap.get(activeChapter.source_url);
      exportChapterVideoFromR2(activeChapter, info, $('btnModalExportVideo'), $('chapterModalMsg'));
    });

    $('btnModalExportTxt')?.addEventListener('click', () => {
      if (!activeChapter) return;
      downloadTextFile(
        buildChapterExportFilename(activeChapter, 'txt'),
        formatChapterAsTxt(activeChapter),
        'text/plain;charset=utf-8'
      );
    });

    $('btnModalExportJson')?.addEventListener('click', () => {
      if (!activeChapter) return;
      downloadTextFile(
        buildChapterExportFilename(activeChapter, 'json'),
        formatChapterAsJson(activeChapter),
        'application/json;charset=utf-8'
      );
    });
  }

  return {
    wire,
    render: renderGuestGate,
    activate: refresh,
    openChapterModal
  };
}
