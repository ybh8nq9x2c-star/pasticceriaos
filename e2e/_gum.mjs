import { chromium } from '@playwright/test';
for (const opts of [{ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }, { channel: 'chromium', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }]) {
  const b = await chromium.launch(opts);
  const ctx = await b.newContext({ permissions: ['microphone'] });
  const p = await ctx.newPage();
  await p.goto('http://localhost:3520/login');
  const r = await p.evaluate(async () => { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const rec = new MediaRecorder(s, { mimeType: 'audio/webm;codecs=opus' }); rec.start(); return 'ok ' + rec.state; } catch (e) { return String(e); } });
  console.log(JSON.stringify(opts.channel ?? 'default'), r);
  await b.close();
}
