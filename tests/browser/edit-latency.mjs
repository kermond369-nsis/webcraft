import assert from 'node:assert/strict';

const WARMUP_ROUNDS = 2;
const MEASURED_ROUNDS = 20;
const SCREENCAST = { format: 'jpeg', quality: 75, maxWidth: 160, maxHeight: 120, everyNthFrame: 1 };

// Run in the game page. Keep the crosshair on the blue backing or on the placed red wool.
function targetReady(placed) {
  const hit = player.targetHit;
  const state = cm.getStats();
  return g.input.isGameplayActive() && player.grounded && player.gameMode === 'creative' &&
    state.loadedChunks >= 137 && !state.pendingChunks && !state.pendingUploads &&
    !(state.pendingRemeshes ?? cm.remeshQueue.size) &&
    cm.getBlock(8, 50, 5) === 220 && cm.getBlock(8, 50, 6) === (placed ? 219 : 0) &&
    hit?.blockId === (placed ? 219 : 220) && hit.blockPos[0] === 8 &&
    hit.blockPos[1] === 50 && hit.blockPos[2] === (placed ? 6 : 5);
}

// Decode after recording so image reads never block an input or a measured frame.
async function readColors(images) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 24;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const result = [];
  const image = new Image();
  for (const jpeg of images) {
    image.src = 'data:image/jpeg;base64,' + jpeg;
    await image.decode();
    if (image.naturalWidth !== 160 || image.naturalHeight !== 120) {
      throw new Error('Unexpected screencast dimensions');
    }
    // Count pixels across both faces. Red break particles can cover a small patch.
    ctx.drawImage(image, 68, 52, 24, 24, 0, 0, 24, 24);
    const bytes = ctx.getImageData(0, 0, 24, 24).data;
    let red = 0, blue = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i] > Math.max(bytes[i + 1], bytes[i + 2]) + 20) red++;
      if (bytes[i + 2] > Math.max(bytes[i], bytes[i + 1]) + 20) blue++;
    }
    const area = canvas.width * canvas.height;
    let color = 'other';
    if (red > 0.8 * area) color = 'red';
    if (blue > 0.2 * area) color = 'blue';
    result.push({ color, red, blue });
  }
  return result;
}

function summarize(values) {
  values.sort((a, b) => a - b);
  assert.equal(values.length, MEASURED_ROUNDS);
  const pct = p => values[Math.ceil(values.length * p) - 1];
  return { samples: values.length, p50Ms: pct(0.5), p95Ms: pct(0.95), maxMs: values.at(-1) };
}

export async function editLatency(page) {
  await page.evaluate(() => {
    // As in S4, skip submissions during the initial load on slow software renderers.
    g.getRenderer().render = () => {};
    cm.setBlock(8, 48, 8, 3);
    cm.setBlock(8, 50, 5, 220);
    cm.setBlock(8, 50, 6, 0);
    g.teleportPlayer(8.5, 49, 8.5);
    player.setRotation(0, 0);
    inv.setSlot(0, 219, 64);
    inv.selectHotbar(0);
    window.editInputs = [];
    document.addEventListener('mousedown', event => {
      if (event.isTrusted) {
        window.editInputs.push({ button: event.button, ms: performance.timeOrigin + event.timeStamp });
      }
    }, true);
  });
  try {
    await page.waitForFunction(targetReady, false, { timeout: 300000 });
  } finally {
    await page.evaluate(() => { delete g.getRenderer().render; });
  }
  const session = await page.context().newCDPSession(page);
  const frames = [];
  let ackError;
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    session.send('Page.screencastFrameAck', { sessionId }).catch(error => { ackError = error; });
    frames.push({ data, ms: metadata.timestamp * 1000 });
  });
  const twoFrames = () => page.evaluate(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const rounds = WARMUP_ROUNDS + MEASURED_ROUNDS;
  try {
    await twoFrames();
    await session.send('Page.startScreencast', SCREENCAST);
    await twoFrames();
    await page.waitForTimeout(300);
    for (let i = 0; i < rounds; i++) {
      for (const button of ['right', 'left']) {
        await page.mouse.down({ button });
        await page.mouse.up({ button });
        await page.waitForFunction(targetReady, button === 'right');
        await twoFrames();
        // Let the debris from mining expire before the next placement.
        await page.waitForTimeout(button === 'left' ? 750 : 150);
        if (ackError) throw ackError;
      }
    }
    await session.send('Page.stopScreencast');
  } finally {
    await session.detach();
  }

  const inputs = await page.evaluate(() => window.editInputs);
  assert.equal(inputs.length, rounds * 2);
  const colors = await page.evaluate(readColors, frames.map(frame => frame.data));
  for (const [i, frame] of frames.entries()) {
    assert.ok(Number.isFinite(frame.ms) && (!i || frame.ms >= frames[i - 1].ms), 'Invalid frame time');
  }
  const results = { place: [], mine: [] };
  for (const [i, input] of inputs.entries()) {
    const place = i % 2 === 0;
    const action = place ? 'place' : 'mine';
    const next = inputs[i + 1]?.ms ?? Infinity;
    assert.equal(input.button, place ? 2 : 0);
    const start = frames.findIndex(frame => frame.ms >= input.ms);
    assert.ok(start > 0, 'Missing pre-input frame for click ' + i);
    assert.equal(colors[start - 1].color, place ? 'blue' : 'red', 'Wrong initial color for click ' + i);
    const first = frames.findIndex((frame, j) =>
      j >= start && frame.ms < next && colors[j].color === (place ? 'red' : 'blue'));
    assert.ok(first >= start, 'Missing color transition for click ' + i);
    const latencyMs = +(frames[first].ms - input.ms).toFixed(3);
    const warmup = i < WARMUP_ROUNDS * 2;
    if (!warmup) results[action].push(latencyMs);
    console.log('edit', JSON.stringify({
      action, warmup, inputMs: input.ms, frameMs: frames[first].ms, latencyMs, ...colors[first],
    }));
  }
  console.log('latency', JSON.stringify({
    frames: frames.length, place: summarize(results.place), mine: summarize(results.mine),
  }));
}
