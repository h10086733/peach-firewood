const SETS = {
  split: ["split1", "split2", "split3", "split4", "split5", "split6", "split7", "split8"],
  knock: ["knock1", "knock2", "knock3", "knock4", "knock5", "knock6"],
  thud: ["thud1", "thud2", "thud3", "thud4"],
} as const;

type SoundSet = keyof typeof SETS;

const AMBIENCE_LEVEL = 0.34;
const STREAM_LEVEL = 0.65;

type Tone = { type: BiquadFilterType; frequency: number };

export class WoodAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly lastPlayed = new Map<SoundSet, string>();
  private muted = false;

  /** Browsers only allow sound after a gesture, so the first tap calls this. */
  unlock(): void {
    if (!this.context) {
      this.context = new AudioContext();
      this.master = this.context.createGain();
      this.master.gain.value = this.muted ? 0 : 1;
      const limiter = this.context.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.ratio.value = 6;
      this.master.connect(limiter).connect(this.context.destination);
      for (const name of Object.values(SETS).flat()) {
        void this.load(name);
      }
      this.startStream();
      void this.load("forest").then(() => this.startAmbience());
    }
    if (this.context.state === "suspended") {
      void this.context.resume();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.context && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 1, this.context.currentTime, 0.04);
    }
  }

  setPaused(paused: boolean): void {
    if (this.context) {
      void (paused ? this.context.suspend() : this.context.resume());
    }
  }

  play(set: SoundSet, volume: number, rate = 1, pan = 0, tone?: Tone): void {
    if (!this.context || !this.master || volume < 0.02) {
      return;
    }
    const ready = SETS[set].filter((name) => this.buffers.has(name));
    const fresh = ready.filter((name) => name !== this.lastPlayed.get(set));
    const pool = fresh.length > 0 ? fresh : ready;
    const name = pool[Math.floor(Math.random() * pool.length)];
    const buffer = name && this.buffers.get(name);
    if (!buffer) {
      return;
    }
    this.lastPlayed.set(set, name);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate * (0.94 + Math.random() * 0.12);
    const gain = this.context.createGain();
    gain.gain.value = Math.min(1, volume);
    const panner = this.context.createStereoPanner();
    panner.pan.value = Math.max(-0.7, Math.min(0.7, pan));
    let output: AudioNode = source;
    if (tone) {
      const filter = this.context.createBiquadFilter();
      filter.type = tone.type;
      filter.frequency.value = tone.frequency;
      output = source.connect(filter);
    }
    output.connect(gain).connect(panner).connect(this.master);
    source.start();
  }

  /** Dry snap on top, the recorded split in the middle, and the log's own hollow knock below. */
  split(size: number, pan: number): void {
    const rate = 1.12 - Math.min(0.24, size * 0.3);
    this.play("split", 1, rate, pan);
    this.play("split", 0.6, rate * 1.4, pan, { type: "highpass", frequency: 2400 });
    this.boom(0.32 + Math.min(0.2, size * 0.3), 150 - Math.min(50, size * 70), 0.12);
  }

  /** Wood landing on turf: muffled, with weight underneath. */
  land(strength: number, rate: number, pan: number): void {
    this.play("thud", 0.35 + strength * 0.65, rate * 0.86, pan, { type: "lowpass", frequency: 1500 });
    this.boom(strength * 0.5, 78 * rate, 0.2);
  }

  /** Air moving past the axe head. */
  swing(pan: number): void {
    const { context, master } = this;
    if (!context || !master) {
      return;
    }
    const now = context.currentTime;
    const source = context.createBufferSource();
    source.buffer = noiseBuffer(context, 0.26);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.4;
    band.frequency.setValueAtTime(320, now);
    band.frequency.exponentialRampToValueAtTime(1500, now + 0.19);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.5, now + 0.16);
    gain.gain.linearRampToValueAtTime(0, now + 0.24);
    const panner = context.createStereoPanner();
    panner.pan.value = pan;
    source.connect(band).connect(gain).connect(panner).connect(master);
    source.start();
  }

  private boom(volume: number, pitch: number, seconds: number): void {
    const { context, master } = this;
    if (!context || !master || volume < 0.03) {
      return;
    }
    const now = context.currentTime;
    const tone = context.createOscillator();
    tone.frequency.setValueAtTime(pitch, now);
    tone.frequency.exponentialRampToValueAtTime(pitch * 0.55, now + seconds);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
    tone.connect(gain).connect(master);
    tone.start(now);
    tone.stop(now + seconds + 0.02);
  }

  private startStream(): void {
    const { context, master } = this;
    if (!context || !master) {
      return;
    }
    const source = context.createBufferSource();
    source.buffer = streamBuffer(context);
    source.loop = true;
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.gain.linearRampToValueAtTime(STREAM_LEVEL, context.currentTime + 2.5);
    source.connect(gain).connect(master);
    source.start();
  }

  /** A short plucked phrase in a pentatonic scale, played when a bundle is finished. */
  pluck(step: number): void {
    const { context, master } = this;
    if (!context || !master) {
      return;
    }
    const scale = [0, 2, 4, 7, 9, 12, 14, 16];
    [0, 2, 1, 4].forEach((note, i) => {
      const start = context.currentTime + 0.25 + i * 0.17;
      const pitch = 293.66 * 2 ** (scale[(note + step) % scale.length] / 12);
      [1, 2, 3].forEach((harmonic) => {
        const tone = context.createOscillator();
        tone.type = "triangle";
        tone.frequency.value = pitch * harmonic;
        const gain = context.createGain();
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.16 / harmonic ** 2, start + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.5 / harmonic);
        tone.connect(gain).connect(master);
        tone.start(start);
        tone.stop(start + 1.6);
      });
    });
  }

  private async load(name: string): Promise<void> {
    if (!this.context) {
      return;
    }
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}sounds/${name}.mp3`);
      this.buffers.set(name, await this.context.decodeAudioData(await response.arrayBuffer()));
    } catch (error) {
      console.warn(`sound ${name} unavailable`, error);
    }
  }

  private startAmbience(): void {
    const buffer = this.buffers.get("forest");
    if (!this.context || !this.master || !buffer) {
      return;
    }
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = this.context.createGain();
    gain.gain.value = 0;
    gain.gain.linearRampToValueAtTime(AMBIENCE_LEVEL, this.context.currentTime + 2);
    source.connect(gain).connect(this.master);
    source.start();
  }
}

function noiseBuffer(context: BaseAudioContext, seconds: number): AudioBuffer {
  const buffer = context.createBuffer(1, Math.ceil(seconds * context.sampleRate), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/** A small stream: a soft wash of filtered noise with many short rising bubble tones. Loops without a seam. */
function streamBuffer(context: BaseAudioContext): AudioBuffer {
  const rate = context.sampleRate;
  const length = Math.floor(rate * 9);
  const overlap = Math.floor(rate * 0.8);
  const buffer = context.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel += 1) {
    const raw = new Float32Array(length + overlap);
    let slow = 0;
    let fast = 0;
    const slowShare = 1 - Math.exp((-2 * Math.PI * 260) / rate);
    const fastShare = 1 - Math.exp((-2 * Math.PI * 1300) / rate);
    for (let i = 0; i < raw.length; i += 1) {
      const white = Math.random() * 2 - 1;
      slow += (white - slow) * slowShare;
      fast += (white - fast) * fastShare;
      const swell = 0.8 + 0.2 * Math.sin((i / rate) * 1.7 + channel * 2);
      raw[i] = (fast - slow) * 0.34 * swell;
    }
    for (let bubble = 0; bubble < 420; bubble += 1) {
      const start = Math.floor(Math.random() * (raw.length - rate * 0.09));
      const pitch = 420 + Math.random() ** 2 * 1300;
      const life = 0.012 + Math.random() * 0.03;
      const level = 0.02 + Math.random() ** 3 * 0.1;
      let phase = 0;
      for (let i = 0; i < rate * 0.09; i += 1) {
        const t = i / rate;
        phase += (2 * Math.PI * pitch * (1 + t * 5)) / rate;
        raw[start + i] += Math.sin(phase) * level * Math.min(1, t / 0.002) * Math.exp(-t / life);
      }
    }
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      const blend = i < overlap ? i / overlap : 1;
      data[i] = raw[i] * Math.sqrt(blend) + (i < overlap ? raw[length + i] * Math.sqrt(1 - blend) : 0);
    }
  }
  return buffer;
}
