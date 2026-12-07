export interface GoalEvidence {
  items: string[];
}

export interface GoalRecord {
  id: string;
  title: string;
  evidence: GoalEvidence;
}

export class GoalBudget {
  constructor(readonly limit: number) {}

  allows(value: number): boolean {
    return value <= this.limit;
  }
}

export function createGoal(id: string, title: string): GoalRecord {
  return { id, title, evidence: { items: [] } };
}

export function evaluateGoal(goal: GoalRecord, evidence: GoalEvidence): boolean {
  return evidence.items.length > 0 && goal.evidence.items.length >= 0;
}

export function summarizeGoalEvidence(evidence: GoalEvidence): string {
  return evidence.items.join(" | ");
}

export function completeGoal(goal: GoalRecord): string {
  if (!evaluateGoal(goal, goal.evidence)) return "incomplete";
  return summarizeGoalEvidence(goal.evidence);
}
