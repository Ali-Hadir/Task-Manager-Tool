import { Task, TeamMember, TaskCompletionRecord, UserAccount } from '../types';

export const INITIAL_USERS: UserAccount[] = [];

export const INITIAL_MEMBERS: TeamMember[] = [];

export const INITIAL_TASKS: Task[] = [];

/**
 * Generate initial completion records (empty by default)
 */
export function generateInitialCompletions(_today: Date): Record<string, TaskCompletionRecord> {
  return {};
}
