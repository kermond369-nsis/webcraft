import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const {
  SoundEngine,
  NOTE_INSTRUMENTS,
  NOTE_BASE_FREQ_HZ,
  NOTE_PITCH_NAMES,
  getNoteFrequency,
  getInstrumentDisplayName,
  resolveNoteInstrument,
} = await vite.ssrLoadModule('/src/audio/SoundEngine.ts');
const { BlockId } = await vite.ssrLoadModule('/src/voxel/BlockRegistry.ts');

class FakeAudioParam {
  constructor() {
    this.value = 0;
    this.setCalls = [];
    this.linearCalls = [];
    this.exponentialCalls = [];
    this.targetCalls = [];
  }

  setValueAtTime(value, time) {
    this.value = value;
    this.setCalls.push({ value, time });
    return this;
  }

  linearRampToValueAtTime(value, time) {
    this.value = value;
    this.linearCalls.push({ value, time });
    return this;
  }

  exponentialRampToValueAtTime(value, time) {
    this.value = value;
    this.exponentialCalls.push({ value, time });
    return this;
  }

  setTargetAtTime(value, time, constant) {
    this.value = value;
    this.targetCalls.push({ value, time, constant });
    return this;
  }
}

class FakeAudioNode {
  constructor(context, kind) {
    this.context = context;
    this.kind = kind;
    this.connections = [];
    this.startCalls = [];
    this.stopCalls = [];
    this.type = '';
    this.buffer = null;
    this.frequency = new FakeAudioParam();
    this.gain = new FakeAudioParam();
    this.Q = new FakeAudioParam();
    this.threshold = new FakeAudioParam();
    this.knee = new FakeAudioParam();
    this.ratio = new FakeAudioParam();
    this.attack = new FakeAudioParam();
    this.release = new FakeAudioParam();
  }

  connect(destination) {
    this.connections.push(destination);
    return destination;
  }

  disconnect() {}

  start(time = 0) {
    this.startCalls.push(time);
    this.context.startedSources.push(this);
  }

  stop(time = 0) {
    this.stopCalls.push(time);
  }
}

class FakeAudioContext {
  static instances = [];

  static reset() {
    FakeAudioContext.instances = [];
  }

  constructor() {
    this.state = 'suspended';
    this.currentTime = 0;
    this.sampleRate = 8000;
    this.destination = new FakeAudioNode(this, 'destination');
    this.nodes = [];
    this.startedSources = [];
    this.resumeCalls = 0;
    this.closeCalls = 0;
    this.bufferCreations = [];
    FakeAudioContext.instances.push(this);
  }

  createNode(kind) {
    const node = new FakeAudioNode(this, kind);
    this.nodes.push(node);
    return node;
  }

  createGain() {
    return this.createNode('gain');
  }

  createOscillator() {
    return this.createNode('oscillator');
  }

  createBiquadFilter() {
    return this.createNode('filter');
  }

  createDynamicsCompressor() {
    return this.createNode('compressor');
  }

  createBufferSource() {
    return this.createNode('buffer-source');
  }

  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    const buffer = {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData(channel) {
        return data[channel];
      },
    };
    this.bufferCreations.push(buffer);
    return buffer;
  }

  resume() {
    this.resumeCalls++;
    this.state = 'running';
    return Promise.resolve();
  }

  close() {
    this.closeCalls++;
    this.state = 'closed';
    return Promise.resolve();
  }
}

function installFakeAudio(t) {
  FakeAudioContext.reset();
  const previousAudio = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const previousWebkit = Object.getOwnPropertyDescriptor(globalThis, 'webkitAudioContext');
  globalThis.AudioContext = FakeAudioContext;
  globalThis.webkitAudioContext = undefined;
  t.after(() => {
    if (previousAudio) Object.defineProperty(globalThis, 'AudioContext', previousAudio);
    else delete globalThis.AudioContext;
    if (previousWebkit) Object.defineProperty(globalThis, 'webkitAudioContext', previousWebkit);
    else delete globalThis.webkitAudioContext;
  });
}

test('AudioContext is created lazily once and resumes on unlock', (t) => {
  installFakeAudio(t);
  const engine = new SoundEngine();
  assert.equal(FakeAudioContext.instances.length, 0);
  assert.equal(engine.isAvailable(), true);
  assert.equal(FakeAudioContext.instances.length, 0);

  assert.equal(engine.unlock(), true);
  assert.equal(FakeAudioContext.instances.length, 1);
  const ctx = FakeAudioContext.instances[0];
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(ctx.state, 'running');

  assert.equal(engine.unlock(), true);
  assert.equal(FakeAudioContext.instances.length, 1);
  assert.equal(ctx.resumeCalls, 1);
  engine.dispose();
});

test('library works as a graceful no-op without any AudioContext constructor', (t) => {
  const previousAudio = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const previousWebkit = Object.getOwnPropertyDescriptor(globalThis, 'webkitAudioContext');
  globalThis.AudioContext = undefined;
  globalThis.webkitAudioContext = undefined;
  t.after(() => {
    if (previousAudio) Object.defineProperty(globalThis, 'AudioContext', previousAudio);
    else delete globalThis.AudioContext;
    if (previousWebkit) Object.defineProperty(globalThis, 'webkitAudioContext', previousWebkit);
    else delete globalThis.webkitAudioContext;
  });

  const engine = new SoundEngine();
  assert.equal(engine.isAvailable(), false);
  assert.equal(engine.unlock(), false);
  assert.doesNotThrow(() => {
    engine.playClick(true);
    engine.playNote(12, 'harp');
    engine.playExplosion();
  });
  assert.doesNotThrow(() => engine.dispose());
});

test('muting suppresses sound before context creation and updates an existing master gain', (t) => {
  installFakeAudio(t);
  const engine = new SoundEngine();
  engine.setMuted(true);
  assert.equal(engine.isMuted(), true);
  engine.playClick(true);
  assert.equal(FakeAudioContext.instances.length, 0);

  engine.unlock();
  const ctx = FakeAudioContext.instances[0];
  const master = ctx.nodes.find((node) => node.kind === 'gain');
  assert.ok(master);
  assert.equal(master.gain.setCalls[0].value, 0);
  const mutedSources = ctx.startedSources.length;
  engine.playClick(true);
  engine.playNote(12, 'bell');
  assert.equal(ctx.startedSources.length, mutedSources);

  engine.setMuted(false);
  assert.equal(master.gain.targetCalls.at(-1).value, 0.65);
  engine.playClick(true);
  const audibleSources = ctx.startedSources.length;
  assert.ok(audibleSources > mutedSources);

  engine.setMuted(true);
  assert.equal(master.gain.targetCalls.at(-1).value, 0);
  const beforeMuted = ctx.startedSources.length;
  engine.playPiston(true);
  assert.equal(ctx.startedSources.length, beforeMuted);

  engine.setVolume(2);
  assert.equal(engine.getVolume(), 1);
  engine.setVolume(-1);
  assert.equal(engine.getVolume(), 0);
  engine.setVolume(0.4);
  engine.setMuted(false);
  assert.equal(master.gain.targetCalls.at(-1).value, 0.4);
  engine.dispose();
});

test('dispose releases the context once and a fresh engine can re-enter a world cleanly', (t) => {
  installFakeAudio(t);
  const first = new SoundEngine();
  first.unlock();
  first.playNote(12, 'harp');
  const firstCtx = FakeAudioContext.instances[0];
  assert.ok(firstCtx.startedSources.every((source) => source.stopCalls.length > 0));
  assert.ok(firstCtx.startedSources.every((source) => source.connections.length > 0));

  first.dispose();
  assert.equal(firstCtx.closeCalls, 1);
  assert.equal(firstCtx.state, 'closed');
  first.dispose();
  assert.equal(firstCtx.closeCalls, 1);
  assert.equal(first.unlock(), false);
  const sourcesAfterDispose = firstCtx.startedSources.length;
  first.playClick(true);
  assert.equal(firstCtx.startedSources.length, sourcesAfterDispose);

  const second = new SoundEngine();
  assert.equal(second.unlock(), true);
  assert.equal(FakeAudioContext.instances.length, 2);
  const secondCtx = FakeAudioContext.instances[1];
  second.playClick(false);
  assert.ok(secondCtx.startedSources.length > 0);
  assert.equal(firstCtx.state, 'closed');
  second.dispose();
  assert.equal(secondCtx.closeCalls, 1);
});

test('note instrument helpers preserve MC 1.17 pitch and material mappings', () => {
  assert.equal(NOTE_PITCH_NAMES.length, 25);
  assert.equal(NOTE_PITCH_NAMES[0], 'F#3');
  assert.equal(NOTE_PITCH_NAMES[15], 'A4');
  assert.ok(Math.abs(NOTE_BASE_FREQ_HZ - 369.9944227116344) < 1e-12);
  assert.ok(Math.abs(getNoteFrequency(15) - 440) < 1e-9);
  assert.equal(getNoteFrequency(-10), getNoteFrequency(0));
  assert.equal(getNoteFrequency(99), getNoteFrequency(24));

  assert.equal(resolveNoteInstrument(BlockId.AMETHYST_BLOCK), 'amethyst_chime');
  assert.equal(resolveNoteInstrument(BlockId.COPPER_BLOCK), 'copper_bell');
  assert.equal(resolveNoteInstrument(BlockId.OAK_PLANKS), 'bass');
  assert.equal(resolveNoteInstrument(BlockId.STONE), 'basedrum');
  assert.equal(resolveNoteInstrument(BlockId.SAND), 'snare');
  assert.equal(resolveNoteInstrument(BlockId.GLASS), 'hat');
  assert.equal(resolveNoteInstrument(BlockId.SNOW_BLOCK), 'chime');
  assert.equal(resolveNoteInstrument(BlockId.REDSTONE_BLOCK), 'bell');
  assert.equal(resolveNoteInstrument(BlockId.AIR), 'harp');
});

test('every note instrument maps to at least one synthesized and stopped source', (t) => {
  installFakeAudio(t);
  const instruments = NOTE_INSTRUMENTS;
  assert.equal(instruments.length, 17);
  const engine = new SoundEngine();
  engine.unlock();
  const ctx = FakeAudioContext.instances[0];

  for (let i = 0; i < instruments.length; i++) {
    const instrument = instruments[i];
    assert.ok(getInstrumentDisplayName(instrument).length > 0);
    const before = ctx.startedSources.length;
    engine.playNote(12, instrument);
    assert.ok(ctx.startedSources.length > before, instrument + ' should synthesize audio');
    const created = ctx.startedSources.slice(before);
    assert.ok(created.every((source) => source.stopCalls.length > 0), instrument + ' should stop all sources');
    assert.ok(created.some((source) => source.connections.length > 0), instrument + ' should connect to output');
  }
  engine.dispose();
});

test('public sound events map to synthesized audio and all sources schedule stop', (t) => {
  installFakeAudio(t);
  const engine = new SoundEngine();
  engine.unlock();
  const ctx = FakeAudioContext.instances[0];
  const events = [
    ['click', () => engine.playClick(true)],
    ['piston', () => engine.playPiston(true)],
    ['burnout', () => engine.playTorchBurnout()],
    ['door', () => engine.playDoor(true, true)],
    ['thunder', () => engine.playThunder()],
    ['wax', () => engine.playWaxApply()],
    ['scrape', () => engine.playCopperScrape(true)],
    ['cleanse', () => engine.playOxidationCleanse()],
    ['spyglass', () => engine.playSpyglass(true)],
    ['amethyst', () => engine.playAmethystChime(2)],
    ['berry', () => engine.playBerryPluck()],
    ['dripstone', () => engine.playDripstoneBreak()],
    ['candle_ignite', () => engine.playCandleIgnite()],
    ['candle_extinguish', () => engine.playCandleExtinguish()],
    ['axolotl', () => engine.playAxolotlChirp()],
    ['snow', () => engine.playSnowStep()],
    ['hurt', () => engine.playHurt()],
    ['death', () => engine.playDeath()],
    ['eat', () => engine.playEat()],
    ['burp', () => engine.playBurp()],
    ['drink', () => engine.playDrink()],
    ['pickup', () => engine.playItemPickup()],
    ['effect', () => engine.playEffectApply(true)],
    ['explosion', () => engine.playExplosion()],
    ['fuse', () => engine.playFuse()],
    ['bow', () => engine.playBowShoot()],
    ['arrow', () => engine.playArrowHit()],
    ['splash', () => engine.playSplash(0.8)],
    ['fizz', () => engine.playFizz()],
    ['fire', () => engine.playFireCrack()],
    ['anvil', () => engine.playAnvil()],
    ['brew', () => engine.playBrew()],
    ['chest_open', () => engine.playChestOpen()],
    ['chest_close', () => engine.playChestClose()],
    ['disc', () => engine.playDiscMelody(0)],
  ];

  for (const [name, play] of events) {
    const before = ctx.startedSources.length;
    play();
    assert.ok(ctx.startedSources.length > before, name + ' should emit audio');
  }
  assert.ok(ctx.startedSources.every((source) => source.stopCalls.length > 0));
  engine.dispose();
});
