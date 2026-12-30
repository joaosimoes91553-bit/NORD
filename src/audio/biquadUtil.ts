/**
 * Web Audio BiquadFilterNode quirk: for 'lowpass' and 'highpass' the Q AudioParam is expressed in DECIBELS
 * (linear Q = 10^(Q/20)); for bandpass / peaking / notch / allpass it is a plain linear Q.
 * So `lp.Q.value = Math.SQRT1_2` does NOT give a Butterworth response (it is +0.707 dB, i.e. linear Q 1.085,
 * which peaks at the cut-off). Use these helpers whenever a linear Q is meant.
 */
export function linearQToDb(qLinear: number): number {
  return 20 * Math.log10(Math.max(1e-6, qLinear));
}

/** Q value to assign to a lowpass/highpass BiquadFilterNode for a desired LINEAR Q. */
export function lowHighPassQ(qLinear: number): number {
  return linearQToDb(qLinear);
}

/** Butterworth 2nd-order section (linear Q = 1/sqrt(2)) expressed for lowpass/highpass nodes. */
export const BUTTERWORTH_Q_DB = linearQToDb(Math.SQRT1_2);

/** Linear Q values of a 4th-order Butterworth made of two cascaded sections. */
export const BUTTERWORTH4_Q_LINEAR: readonly [number, number] = [0.5411961001461969, 1.3065629648763766];
