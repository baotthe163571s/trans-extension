import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNovelResearchPrompt,
  buildTranslationSystemInstruction,
  buildTranslationUserPrompt,
  formatNovelContextBlock
} from '../src/shared/prompts.js';

test('buildNovelResearchPrompt includes Vietnamese fan-translation lookup when targetLang is vi', () => {
  const prompt = buildNovelResearchPrompt({
    title: 'Thất nghiệp chuyển sinh',
    sourceLang: 'en',
    targetLang: 'vi'
  });
  assert.match(prompt, /Thất nghiệp chuyển sinh/);
  assert.match(prompt, /Google Search/);
  assert.match(prompt, /Hako\/DocLN/i);
  assert.match(prompt, /"characters"/);
  assert.match(prompt, /"glossary"/);
});

test('formatNovelContextBlock renders characters, pronouns, and glossary', () => {
  const block = formatNovelContextBlock({
    canonicalTitle: 'Shadow Slave',
    vietnameseTitle: 'Nô Lệ Bóng Tối',
    genre: 'Dark Fantasy',
    toneAndStyle: 'U ám, sắc sảo, hài hước khô khan',
    pronounRules: 'Sunny xưng tôi/ta tùy đối tượng',
    characters: [
      {
        nameOriginal: 'Sunny',
        nameTranslated: 'Sunny',
        gender: 'Nam',
        personality: 'Lanh lợi, đa nghi',
        pronouns: 'Xưng tôi với Nephis, gọi Kai là cậu'
      }
    ],
    glossary: [
      { term: 'Nightmare Spell', translation: 'Lời Nguyền Ác Mộng', note: 'Hệ thống thế giới' }
    ]
  });

  assert.match(block, /Shadow Slave/);
  assert.match(block, /Nô Lệ Bóng Tối/);
  assert.match(block, /Sunny -> Sunny/);
  assert.match(block, /Nightmare Spell => Lời Nguyền Ác Mộng/);
});

test('buildTranslationSystemInstruction injects novel context and custom instructions', () => {
  const sys = buildTranslationSystemInstruction({
    sourceLang: 'en',
    targetLang: 'vi',
    styleId: 'natural-ln',
    novelProfile: { canonicalTitle: 'Re:Zero', toneAndStyle: 'Căng thẳng, tâm lý sâu sắc' },
    customInstructions: 'Giữ nguyên tên Subaru và Emilia.'
  });
  assert.match(sys, /Re:Zero/);
  assert.match(sys, /Giữ nguyên tên Subaru và Emilia/);
  assert.match(sys, /Tiếng Việt/);
});

test('buildTranslationUserPrompt includes rolling previous context and numbered paragraphs', () => {
  const prompt = buildTranslationUserPrompt({
    previousContext: [
      { original: '"Wait for me!"', translated: '"Chờ tớ với!"' }
    ],
    paragraphs: [
      { id: 'p_0', text: 'He turned around slowly.' },
      { id: 'p_1', text: '"Hurry up, then."' }
    ]
  });

  assert.match(prompt, /Chờ tớ với/);
  assert.match(prompt, /"id": "p_0"/);
  assert.match(prompt, /"id": "p_1"/);
});
