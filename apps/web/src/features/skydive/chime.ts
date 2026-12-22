// The two soft notes Skydive's page plays as it starts and stops listening to the owner: synthesized
// here, so the page ships no sound of its own.

let shared: AudioContext | null = null;

const NOTES = {
  listen: [880, 1318.5],
  done: [1174.7, 784],
} as const;

/** Rising as Skydive starts listening, falling as it stops. Silent where audio can't start. */
export function chime(kind: keyof typeof NOTES): void {
  try {
    shared ??= new AudioContext();
    const context = shared;
    const start = context.currentTime + 0.01;
    NOTES[kind].forEach((frequency, i) => {
      const at = start + i * 0.085;
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.type = "sine";
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.05, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.26);
      tone.connect(gain).connect(context.destination);
      tone.start(at);
      tone.stop(at + 0.3);
    });
  } catch {
    // A page that can't play audio stays silent.
  }
}
