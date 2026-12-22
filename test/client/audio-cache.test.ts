import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createChimeAdapter } from '../../client/chime.ts';

test('same-clip plays share decoding, but a rejected decode can be retried and only the newest play starts', async t => {
  const api = createChimeAdapter({} as any);
  const decodes: ReturnType<typeof Promise.withResolvers<AudioBuffer>>[] = [];
  let starts = 0;
  class Audio {
    state = 'running';
    close() { return Promise.resolve(); }
    decodeAudioData() {
      const pending = Promise.withResolvers<AudioBuffer>();
      decodes.push(pending);
      return pending.promise;
    }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createBufferSource() { return { connect() {}, start() { starts++; }, stop() {} }; }
  }
  const prior = globalThis.window;
  Reflect.set(globalThis, 'window', { AudioContext: Audio });
  const audio = api.createAudio(() => api.settingsOf({}));
  t.after(() => { audio.dispose(); Reflect.set(globalThis, 'window', prior); });
  const play = () => audio.play('chime-soft', 500);
  const failed = play();
  decodes[0]!.reject(new Error('fixture'));
  await failed;
  const old = play(), newest = play();
  assert.equal(decodes.length, 2);
  decodes[1]!.resolve({ duration: 0.5 } as AudioBuffer);
  await old;
  assert.equal(starts, 1);
  audio.stop(); await newest;
  const cached = play();
  await Promise.resolve();
  assert.equal(starts, 2);
  assert.equal(decodes.length, 2);
  audio.dispose(); await cached;
});

test('native and compatibility decoders pass exact shipped WAV bytes to Web Audio only on demand', async t => {
  const api = createChimeAdapter({} as any);
  const prior = globalThis.window;
  const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
  const bytes: Buffer[] = [];
  class Audio {
    state = 'running';
    close() { return Promise.resolve(); }
    async decodeAudioData(data: ArrayBuffer) { bytes.push(Buffer.from(data)); throw new Error('no playback'); }
  }
  Reflect.set(globalThis, 'window', { AudioContext: Audio });
  t.after(() => {
    Reflect.set(globalThis, 'window', prior);
    if (descriptor) Object.defineProperty(Uint8Array, 'fromBase64', descriptor);
    else Reflect.deleteProperty(Uint8Array, 'fromBase64');
  });
  for (const fallback of [false, true]) {
    if (fallback) Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: undefined });
    const audio = api.createAudio(() => api.settingsOf({}));
    try {
      assert.equal(bytes.length, 0);
      for (const id of api.SOUND_IDS) {
        await audio.play(id, 50);
        assert.deepEqual(bytes.shift(), await readFile(new URL(`../../assets/sounds/${id}.wav`, import.meta.url)));
      }
    } finally { audio.dispose(); }
  }
});
