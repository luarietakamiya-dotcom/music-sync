import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { perceptualFixture } from '../fixtures/perceptual';
import { wav, tone } from '../helpers/audio';

test('RECORD creates a matched candidate, can be cancelled, switches back to SESSION and exports', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'song.wav', mimeType: 'audio/wav',
    buffer: Buffer.from(wav(perceptualFixture('balanced', 3), 32, true)) });
  await expect(page.locator('#mode-RECORD')).toBeEnabled();
  const original = await page.locator('#a-lufs').innerText();
  await page.locator('#mode-RECORD').click();
  await expect(page.locator('#finish-explanation')).toContainText('RECORDの候補を用意しました');
  await expect(page.locator('#live-result')).toContainText('生演奏収録');
  await expect(page.locator('#match-toggle')).toBeChecked();
  const event = page.waitForEvent('download');
  await page.locator('#wav-button').click();
  expect((await event).suggestedFilename()).toMatch(/wav$/i);
  await page.locator('#mode-SESSION').click();
  await expect(page.locator('#b-name')).toContainText('SESSION');
  await page.evaluate(() => {
    document.getElementById('mode-RECORD')!.click();
    document.getElementById('cancel-button')!.click();
  });
  await expect(page.locator('#status')).toContainText('キャンセル');
  await expect(page.locator('#b-name')).toContainText('SESSION');
  await expect(page.locator('#a-lufs')).toHaveText(original);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.mode-grid').screenshot({ path: 'test-results/record-mobile.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test('RECORD switches change the next take only and the report reflects both controls', async ({ page }) => {
  await page.goto('/');
  const room = page.getByRole('switch', { name: '生感', exact: true });
  const mic = page.getByRole('switch', { name: '新方式', exact: true });
  await expect(room).toBeChecked();
  await expect(mic).toBeChecked();
  await page.locator('#file-input').setInputFiles({ name: 'music.wav', mimeType: 'audio/wav',
    buffer: Buffer.from(wav(perceptualFixture('balanced', 3), 32, true)) });
  await expect(page.locator('#mode-RECORD')).toBeEnabled();
  const original = await page.locator('#a-lufs').innerText();
  await page.locator('#advanced-settings').evaluate((el: HTMLDetailsElement) => { el.open = true; });
  for (const [r, m, label] of [[true,true,'生感＋新方式'], [false,true,'新方式のみ'], [false,false,'両方オフ'], [true,false,'生感のみ']] as const) {
    await room.setChecked(r);
    await mic.setChecked(m);
    await expect(page.locator('#record-choice')).toContainText(label);
    if (!r || !m) await expect(page.locator('#finish-settings-status')).toBeVisible();
    await page.locator('#mode-RECORD').click();
    await expect(page.locator('#live-result')).toContainText(label);
    await expect(page.locator('#finish-settings-status')).toBeHidden();
    await expect(page.locator('#a-lufs')).toHaveText(original);
    await expect(page.locator('#match-toggle')).toBeChecked();
    const download = page.waitForEvent('download');
    await page.locator('#finish-report-button').click();
    const report = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
    const stages = report.attempts.at(-1).mix.stages.map((s: {kind: string}) => s.kind);
    expect(stages.includes('live')).toBe(r);
    expect(stages.includes('recording')).toBe(m);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.mode-grid').screenshot({ path: 'test-results/switches-mobile.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('records a vocal and accompaniment via separate mics without committing a remix to A', async ({ page }) => {
  await page.goto('/');
  await page.locator('#stem-mode').selectOption('vocal-instrumental');
  for (const id of ['studio-restore', 'guitar-double', 'stem-auto-balance']) await page.locator('#' + id).uncheck();
  const file = (name: string, frequency: number) => ({ name, mimeType: 'audio/wav',
    buffer: Buffer.from(wav(tone({ frequency, seconds: 3, sampleRate: 16000, amplitude: 0.08, stereo: true }), 32, true)) });
  await page.locator('#stem-file-input').setInputFiles([file('vocals.wav', 440), file('instrumental.wav', 1600)]);
  await expect(page.locator('#stem-status')).toContainText('2素材を読み込み');
  const a = await page.locator('#a-lufs').innerText();
  await page.locator('#record-room').uncheck();
  await page.locator('#mode-RECORD').click();
  await expect(page.locator('#finish-explanation')).toContainText('仮想マイクを2素材', {timeout: 12000});
  await expect(page.locator('#match-toggle')).toBeChecked();
  await expect(page.locator('#a-lufs')).toHaveText(a);
  await expect(page.locator('#stem-stage')).not.toBeChecked();
  await page.locator('#advanced-settings').evaluate((el: HTMLDetailsElement) => { el.open = true; });
  const event = page.waitForEvent('download');
  await page.locator('#finish-report-button').click();
  const report = JSON.parse(await readFile((await (await event).path())!, 'utf8'));
  expect(report.mode).toBe('RECORD');
  expect(report.sourceMix.tracks[0].microphone.strip.bleed.length).toBe(1);
  const save = page.waitForEvent('download');
  await page.locator('#project-save').click();
  const saved = await (await save).path();
  await page.reload();
  await page.locator('#project-open').setInputFiles(saved!);
  await expect(page.locator('#project-status')).toContainText('プロジェクトを復元しました');
  await expect(page.locator('#mode-RECORD')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#a-lufs')).toHaveText(a);
  await expect(page.locator('#b-name')).toContainText('RECORD');
  await expect(page.locator('#record-room')).not.toBeChecked();
  await expect(page.locator('#record-mic')).toBeChecked();
  await expect(page.locator('#record-choice')).toContainText('新方式のみ');
  await page.locator('#record-mic').uncheck();
  await page.locator('#record-room').check();
  // These two pure tones have almost no low end. The room increases low-side
  // energy enough to trip the existing guard. The stored direct B must survive.
  const b = await page.locator('#b-lufs').innerText();
  await page.locator('#mode-RECORD').click();
  await expect(page.locator('#finish-explanation')).toContainText('低音のSide成分が増えました');
  await expect(page.locator('#live-result')).toContainText('新方式のみ');
  await expect(page.locator('#b-lufs')).toHaveText(b);
  await expect(page.locator('#a-lufs')).toHaveText(a);
});

test('room only skips all STEM microphones even with pending edits', async ({ page }) => {
  await page.goto('/');
  await page.locator('#stem-mode').selectOption('vocal-instrumental');
  for (const id of ['studio-restore', 'guitar-double', 'stem-auto-balance', 'record-mic']) await page.locator('#' + id).uncheck();
  const band = perceptualFixture('balanced', 3);
  const vocal = tone({frequency: 440, sampleRate: band.sampleRate, seconds: 3, amplitude: 0.025, stereo: true});
  await page.locator('#stem-file-input').setInputFiles([
    { name: 'vocals.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav(vocal, 32, true)) },
    { name: 'instrumental.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav(band, 32, true)) },
  ]);
  await expect(page.locator('#stem-status')).toContainText('2素材を読み込み');
  const a = await page.locator('#a-lufs').innerText();
  await page.getByRole('combobox', { name:'vocals.wav の音量' }).selectOption('3');
  await page.locator('#mode-RECORD').click();
  await expect(page.locator('#live-result')).toContainText('生感のみ');
  await expect(page.locator('#finish-explanation')).not.toContainText('仮想マイク');
  await expect(page.locator('#a-lufs')).toHaveText(a);
  await page.locator('#advanced-settings').evaluate((el: HTMLDetailsElement) => { el.open = true; });
  const download = page.waitForEvent('download');
  await page.locator('#finish-report-button').click();
  const roomOnly = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(roomOnly.sourceMix.tracks[0].microphone).toBeUndefined();
  expect(roomOnly.sourceMix.tracks[0].descriptor.gainDb).toBe(3);
});

test('four-track recording uses role-specific inputs and preserves both sources on cancellation', async ({ page }) => {
  await page.goto('/');
  const fixture = perceptualFixture('balanced', 3);
  const files = ['Lead Vocal', 'Guitar', 'Drums', 'Bass'].map((label, i) => {
    const samples = fixture.channels[0].map((x, n) => x * 0.26 + Math.sin(n * (i + 1) * 0.07) * 0.01);
    return { name: label + '.wav', mimeType: 'audio/wav',
      buffer: Buffer.from(wav({ sampleRate: fixture.sampleRate, channels: [samples] }, 32, true)) };
  });
  await page.locator('#stem-file-input').setInputFiles(files);
  await expect(page.locator('#stem-status')).toContainText('4素材を読み込み', { timeout: 20000 });
  const a = await page.locator('#a-lufs').innerText();
  await page.locator('#mode-RECORD').click();
  await expect(page.locator('#finish-explanation')).toContainText('仮想マイクを4素材', { timeout: 20000 });
  await expect(page.locator('#finish-explanation')).toContainText('頭上マイク');
  await expect(page.locator('#finish-explanation')).toContainText('ライン＋アンプ');
  const b = await page.locator('#b-lufs').innerText();
  await page.evaluate(() => {
    document.getElementById('mode-RECORD')!.click();
    document.getElementById('cancel-button')!.click();
  });
  await expect(page.locator('#status')).toContainText('キャンセル');
  await expect(page.locator('#a-lufs')).toHaveText(a);
  await expect(page.locator('#b-lufs')).toHaveText(b);
  await expect(page.locator('#select-b')).toBeEnabled();
});
