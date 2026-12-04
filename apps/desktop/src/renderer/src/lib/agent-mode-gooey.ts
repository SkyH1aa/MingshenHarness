/* Radial particle start/end and scale sequence adapted from React Bits GooeyNav,
   c83b5e7e026f003af33ff9ebc3d93afb5c86ad22. MIT + Commons Clause; see notices. */
export const AGENT_GOOEY_PARTICLE_COUNT = 10;
export const AGENT_GOOEY_DURATION_MS = 820;

export function agentGooeyParticles() {
  return Array.from({ length: AGENT_GOOEY_PARTICLE_COUNT }, (_, index) => {
    const angle = ((Math.PI * 2) / AGENT_GOOEY_PARTICLE_COUNT) * index;
    const reach = 20 + (index % 3) * 3;
    return {
      id: `radial-${index}`,
      start: [Math.cos(angle) * reach, Math.sin(angle) * reach * 0.64],
      end: [Math.cos(angle) * 4, Math.sin(angle) * 3],
      scale: 0.8 + (index % 3) * 0.12,
      rotate: index % 2 ? 18 : -18,
      duration: AGENT_GOOEY_DURATION_MS - (index % 3) * 45,
      tone: index % 3,
    };
  });
}

export function agentGooeyMotionAllowed(
  motion: string | undefined,
  hidden: boolean,
  reduced: boolean,
  locked: boolean,
): boolean {
  return !hidden && !reduced && !locked && motion !== "off";
}
