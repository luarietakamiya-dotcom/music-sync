import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { perceptualFixture } from '../fixtures/perceptual';
import { tone, wav } from '../helpers/audio';

test('SESSION applies a close room, keeps LIVE independent and exports a matched candidate', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({
    name: 'session.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav(perceptualFixture('balanced', 3), 32, true)),
  });
  await expect(page.locator('#mode-SESSION')).toBeEnabled();
  await expect(page.locator('#session-motion')).toBeChecked();
  const a = await page.locator('#a-lufs').innerText();
  await page.locator('#live-venue').selectOption('arena');
  await page.locator('#mode-SESSION').click();
  await expect(page.locator('#live-result')).toContainText('適用済み：生演奏スタジオ（はっきり）');
  await expect(page.locator('#finish-explanation')).toContainText('SESSIONの候補を用意しました');
  await expect(page.locator('#match-toggle')).toBeChecked();
  await page.locator('#select-a').click();
  await page.locator('#select-b').click();
  await page.locator('#advanced-settings').evaluate((el: HTMLDetailsElement) => { el.open = true; });
  const event = page.waitForEvent('download');
  await page.locator('#finish-report-button').click();
  const report = JSON.parse(await readFile((await (await event).path())!, 'utf8'));
  expect(report.mode).toBe('SESSION');
  expect(report.attempts.at(-1).mix.liveSelection).toEqual({ venue: 'session-room', intensity: 'vivid', motion: true });
  await expect(page.locator('#live-result')).toContainText('演奏に合わせて');
  const saved = page.waitForEvent('download');
  await page.locator('#wav-button').click();
  expect((await saved).suggestedFilename()).toContain('.wav');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#session-motion').uncheck();
  await expect(page.locator('#finish-settings-status')).toBeVisible();
  await page.locator('#live-intensity').selectOption('gentle');
  await page.locator('#mode-SESSION').click();
  await expect(page.locator('#live-result')).toContainText('生演奏スタジオ（控えめ）');
  await expect(page.locator('#live-result')).toContainText('従来の響き');
  await expect(page.locator('#live-venue')).toHaveValue('arena');
  await page.locator('.mode-grid').screenshot({ path: 'test-results/session-mobile.png' });
  await page.locator('#mode-LIVE').click();
  await expect(page.locator('#live-result')).toContainText('アリーナ（控えめ）');
  await expect(page.locator('#a-lufs')).toHaveText(a);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test('role placement works alone on two stems and survives project restore, older projects opt out', async ({ page }) => {
  await page.goto('/');
  await page.locator('#stem-mode').selectOption('vocal-instrumental');
  for (const id of ['studio-restore', 'guitar-double', 'stem-auto-balance']) await page.locator('#' + id).uncheck();
  await expect(page.locator('#stem-stage')).not.toBeChecked();
  const file = (name: string, frequency: number) => ({ name, mimeType: 'audio/wav',
    buffer: Buffer.from(wav(tone({ frequency, seconds: 3, sampleRate: 16000, amplitude: 0.08, stereo: true }), 32, true)) });
  await page.locator('#stem-file-input').setInputFiles([file('vocals.wav', 440), file('instrumental.wav', 1600)]);
  await expect(page.locator('#stem-status')).toContainText('2素材を読み込み');
  const save = async () => {
    const event = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#project-save').click();
    return (await (await event).path())!;
  };
  const legacy = unzipSync(await readFile(await save()));
  const manifest = JSON.parse(strFromU8(legacy['manifest.json']));
  delete manifest.state.settings.controls['stem-stage'];
  delete manifest.state.settings.controls['session-motion'];
  delete manifest.state.settings.controls['record-room'];
  delete manifest.state.settings.controls['record-mic'];
  legacy['manifest.json'] = strToU8(JSON.stringify(manifest));
  await page.locator('#stem-stage').check();
  await page.locator('#stem-render').click();
  await expect(page.locator('#stem-status')).toContainText('生演奏の空間配置を2素材に適用');
  await page.locator('#mode-SESSION').click();
  await expect(page.locator('#live-result')).toContainText('生演奏スタジオ');
  await expect(page.locator('#finish-details')).not.toContainText('"waveform"');
  const b = await page.locator('#b-lufs').innerText();
  const saved = await save();
  await page.reload();
  await page.locator('#project-open').setInputFiles(saved);
  await expect(page.locator('#project-status')).toContainText('プロジェクトを復元しました');
  await expect(page.locator('#stem-stage')).toBeChecked();
  await expect(page.locator('#session-motion')).toBeChecked();
  await expect(page.locator('#mode-SESSION')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#b-lufs')).toHaveText(b);
  await page.locator('#record-room').uncheck();
  await page.locator('#record-mic').uncheck();
  await page.locator('#project-open').setInputFiles({
    name: 'older.musicsync.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync(legacy, { level: 0 })),
  });
  await expect(page.locator('#stem-stage')).not.toBeChecked();
  await expect(page.locator('#session-motion')).not.toBeChecked();
  await expect(page.locator('#record-room')).toBeChecked();
  await expect(page.locator('#record-mic')).toBeChecked();
  await expect(page.locator('#project-status')).toContainText('プロジェクトを復元しました');
});

test('an eleven-minute mono WAV uses the streamed SESSION room with the selected intensity', async ({ page }) => {
  test.setTimeout(120000);
  const sampleRate = 8000;
  const samples = Float32Array.from({ length: sampleRate * 660 }, (_, i) => i % 40 < 20 ? 0.1 : -0.1);
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'long-session.wav', mimeType: 'audio/wav',
    buffer: Buffer.from(wav({ sampleRate, channels: [samples] })) });
  await expect(page.locator('#status')).toContainText('分割解析が完了', { timeout: 60000 });
  await page.locator('#live-intensity').selectOption('standard');
  await page.locator('#mode-SESSION').click();
  await expect(page.locator('#live-result')).toContainText('生演奏スタジオ（標準）', { timeout: 60000 });
  await expect(page.locator('#live-result')).toContainText('演奏に合わせて');
  await expect(page.locator('#duration')).toContainText('11:00');
  await expect(page.locator('#match-toggle')).toBeChecked();
  await expect(page.locator('#b-name')).toContainText('SESSION');
});
