import { type DecideInput, type Decider, Decision } from "@pagerless/schema";

/**
 * The fallback decider when cloud/decide is not wired in, or when it fails: rules only.
 * Floor → wake. Anything else → tell. Never "log": with no model to judge, unsure means tell.
 */
export const rulesDecider: Decider = {
  async decide(input: DecideInput): Promise<Decision> {
    if (input.floor) {
      return {
        level: "wake",
        confidence: 1,
        decidedBy: "floor",
        reason: `Floor signal: ${input.floor}`,
        floor: input.floor,
      };
    }
    return { level: "tell", confidence: 0.5, decidedBy: "rules", reason: "New problem; rules say tell", floor: null };
  },
};

export class DecideTimeout extends Error {
  constructor(ms: number) {
    super(`decider did not answer within ${ms} ms`);
    this.name = "DecideTimeout";
  }
}

/**
 * Calls a decider with a deadline, validates its answer, and enforces the floor:
 * a floor problem is always "wake", whatever the decider says.
 */
export async function decideSafely(decider: Decider, input: DecideInput, timeoutMs: number): Promise<Decision> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DecideTimeout(timeoutMs)), timeoutMs);
  });
  try {
    const raw = await Promise.race([decider.decide(input), deadline]);
    const d = Decision.parse(raw);
    if (input.floor) return { ...d, level: "wake", floor: input.floor };
    return d;
  } finally {
    clearTimeout(timer);
  }
}
