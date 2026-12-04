import { describe, expect, it } from "vitest";
import {
  AGENT_GOOEY_DURATION_MS,
  AGENT_GOOEY_PARTICLE_COUNT,
  agentGooeyMotionAllowed,
  agentGooeyParticles,
} from "./agent-mode-gooey";

describe("bounded Agent GooeyNav", () => {
  it("uses a stable bounded radial particle field rather than per-render randomness", () => {
    const particles = agentGooeyParticles();
    expect(particles).toEqual(agentGooeyParticles());
    expect(particles).toHaveLength(AGENT_GOOEY_PARTICLE_COUNT);
    expect(AGENT_GOOEY_PARTICLE_COUNT).toBe(10);
    for (const particle of particles) {
      expect(Math.hypot(...particle.start)).toBeLessThanOrEqual(26);
      expect(Math.hypot(...particle.end)).toBeLessThanOrEqual(4.01);
      expect(particle.duration).toBeGreaterThan(0);
      expect(particle.duration).toBeLessThanOrEqual(AGENT_GOOEY_DURATION_MS);
      expect(particle.tone).toBeGreaterThanOrEqual(0);
      expect(particle.tone).toBeLessThan(3);
    }
  });
  it("settles for disabled, hidden, running and accessibility preference gates", () => {
    expect(agentGooeyMotionAllowed(undefined, false, false, false)).toBe(true);
    expect(agentGooeyMotionAllowed("full", false, false, false)).toBe(true);
    expect(agentGooeyMotionAllowed("off", false, false, false)).toBe(false);
    expect(agentGooeyMotionAllowed(undefined, true, false, false)).toBe(false);
    expect(agentGooeyMotionAllowed(undefined, false, true, false)).toBe(false);
    expect(agentGooeyMotionAllowed(undefined, false, false, true)).toBe(false);
  });
});
