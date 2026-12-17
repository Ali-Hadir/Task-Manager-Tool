import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  Task,
  TeamMember,
  TaskCompletionRecord,
  ViewMode,
  UserAccount,
  UserStatus,
} from '../types';
import {
  formatDateKey,
  getUncompletedPriorDueDates,
  isTaskDueOnDate,
} from '../utils/dateUtils';
import { hashPassword, verifyPassword } from '../utils/authCrypto';
import { db, testFirestoreConnection, handleFirestoreError, OperationType } from '../firebase';
import {
  collection,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  getDocs,
  query,
  where,
  limit,
} from 'firebase/firestore';

interface TaskContextType {
  currentUser: UserAccount | null;
  users: UserAccount[];
  tasks: Task[];
  members: TeamMember[];
  completions: Record<string, TaskCompletionRecord>;
  selectedDate: Date;
  setSelectedDate: (date: Date) => void;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  selectedMemberId: string;
  setSelectedMemberId: (id: string) => void;
  toggleTaskCompletion: (taskId: string, date?: Date) => void;
  setTaskCompletion: (taskId: string, date: Date, completed: boolean) => void;
  updateTaskBidsCount: (taskId: string, date: Date, bidsCount: number | undefined) => Promise<void>;
  markAllForDate: (date: Date, completed: boolean, memberIdFilter?: string) => void;
  addTask: (task: Omit<Task, 'id' | 'createdAt'>) => Task;
  addMultipleTasks: (tasks: Omit<Task, 'id' | 'createdAt'>[]) => Promise<number>;
  updateTask: (task: Task) => void;
  deleteTask: (taskId: string) => void;
  canModifyTask: (task: Task) => boolean;
  addMember: (member: Omit<TeamMember, 'id'>) => TeamMember;
  resetToDemo: () => Promise<void>;
  getDueTasksForDate: (date: Date, memberIdFilter?: string) => Task[];
  getCarryOverDates: (task: Task, date?: Date) => string[];
  isTaskCompleted: (taskId: string, date?: Date) => boolean;
  getTaskCompletion: (taskId: string, date?: Date) => TaskCompletionRecord | undefined;
  isTaskModalOpen: boolean;
  setIsTaskModalOpen: (open: boolean) => void;
  isBulkModalOpen: boolean;
  setIsBulkModalOpen: (open: boolean) => void;
  editingTask: Task | null;
  setEditingTask: (task: Task | null) => void;
  isCloudSynced: boolean;
  // Auth methods
  login: (username: string, password: string) => Promise<{ success: boolean; message?: string }>;
  signUp: (username: string, password: string, name: string, role: string) => Promise<{ success: boolean; message: string }>;
  logout: () => void;
  updateUserStatus: (userId: string, newStatus: UserStatus) => Promise<void>;
  updateUserPassword: (userId: string, newPassword: string) => Promise<void>;
  createApprovedUser: (input: {
    username: string;
    password: string;
    name: string;
    role: string;
  }) => Promise<{ success: boolean; message: string }>;
  deleteUser: (userId: string) => Promise<void>;
}

const TaskContext = createContext<TaskContextType | undefined>(undefined);
const AUTH_STORAGE_KEY = 'taskflow_auth_session_v2';

const MEMBER_COLORS = [
  { bg: 'bg-indigo-50', text: 'text-indigo-700', border: 'border-indigo-200' },
  { bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200' },
  { bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200' },
  { bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200' },
  { bg: 'bg-purple-50', text: 'text-purple-700', border: 'border-purple-200' },
  { bg: 'bg-sky-50', text: 'text-sky-700', border: 'border-sky-200' },
];

function sanitizeSessionUser(user: UserAccount): UserAccount {
  return {
    ...user,
    passwordHash: '',
  };
}

function isMemberAdminRecord(member: TeamMember): boolean {
  return Boolean(
    member.isAdmin ||
      member.id === 'member-1' ||
      member.role.toLowerCase().includes('admin')
  );
}

function buildTeamMemberFromUser(
  user: Pick<UserAccount, 'memberId' | 'name' | 'role' | 'username' | 'isAdmin'>
): TeamMember {
  const initials =
    user.name
      .split(' ')
      .filter(Boolean)
      .map((part) => part[0])
      .join('')
      .toUpperCase()
      .slice(0, 2) || 'TM';

  const colorIdx =
    user.username.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) %
    MEMBER_COLORS.length;

  return {
    id: user.memberId,
    name: user.name.trim(),
    role: user.role.trim() || 'Team Member',
    email: user.username.includes('@') ? user.username : `${user.username}@team.internal`,
    initials,
    isAdmin: Boolean(user.isAdmin),
    color: MEMBER_COLORS[colorIdx],
  };
}

export const TaskProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [viewMode, setViewMode] = useState<ViewMode>('individual');
  const [selectedMemberId, setSelectedMemberId] = useState<string>('all');
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [isCloudSynced, setIsCloudSynced] = useState<boolean>(false);

  const [users, setUsers] = useState<UserAccount[]>([]);
  const [rawTasks, setRawTasks] = useState<Task[]>([]);
  const [rawMembers, setRawMembers] = useState<TeamMember[]>([]);
  const [completions, setCompletions] = useState<Record<string, TaskCompletionRecord>>({});

  // Current logged-in user session (stored without password hash)
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(() => {
    try {
      const stored = localStorage.getItem(AUTH_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as UserAccount;
        if (parsed && parsed.id && parsed.status === 'approved') {
          return parsed;
        }
      }
    } catch (e) {
      console.error('Failed to parse user session', e);
    }
    return null;
  });

  // Connectivity check on startup
  useEffect(() => {
    testFirestoreConnection();
    // Remove legacy v1 session storage key if present
    localStorage.removeItem('taskflow_auth_session_user_v1');
  }, []);

  // Re-verify persisted session against Firestore on mount and listen to own user doc
  useEffect(() => {
    if (!currentUser?.id) return;

    if (!currentUser.isAdmin && currentUser.memberId) {
      setSelectedMemberId(currentUser.memberId);
    }

    const unsubSelf = onSnapshot(
      doc(db, 'users', currentUser.id),
      (snap) => {
        if (!snap.exists()) {
          setCurrentUser(null);
          localStorage.removeItem(AUTH_STORAGE_KEY);
          return;
        }
        const liveUser = snap.data() as UserAccount;
        if (liveUser.status !== 'approved') {
          setCurrentUser(null);
          localStorage.removeItem(AUTH_STORAGE_KEY);
          return;
        }
        const safe = sanitizeSessionUser(liveUser);
        setCurrentUser((prev) =>
          prev && JSON.stringify(prev) === JSON.stringify(safe) ? prev : safe
        );
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(safe));
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, `users/${currentUser.id}`);
      }
    );

    return () => unsubSelf();
  }, [currentUser?.id]);

  // Admin-only Users listener (regular members never load other users' records)
  useEffect(() => {
    if (!currentUser?.id || !currentUser.isAdmin) {
      setUsers([]);
      return;
    }

    const unsubUsers = onSnapshot(
      query(collection(db, 'users'), limit(500)),
      (snapshot) => {
        const loaded: UserAccount[] = [];
        snapshot.forEach((d) => loaded.push(d.data() as UserAccount));
        setUsers(loaded);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'users');
      }
    );

    return () => unsubUsers();
  }, [currentUser?.id, currentUser?.isAdmin]);

  // Workspace data listeners: ONLY active when signed in and approved
  useEffect(() => {
    if (!currentUser?.id || currentUser.status !== 'approved') {
      setRawTasks([]);
      setRawMembers([]);
      setCompletions({});
      setIsCloudSynced(false);
      return;
    }

    const unsubTasks = onSnapshot(
      query(collection(db, 'tasks'), limit(1000)),
      (snapshot) => {
        const loaded: Task[] = [];
        snapshot.forEach((d) => loaded.push(d.data() as Task));
        setRawTasks(loaded);
        setIsCloudSynced(true);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'tasks');
      }
    );

    const unsubMembers = onSnapshot(
      query(collection(db, 'members'), limit(500)),
      (snapshot) => {
        const loaded: TeamMember[] = [];
        snapshot.forEach((d) => loaded.push(d.data() as TeamMember));
        setRawMembers(loaded);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'members');
      }
    );

    const unsubCompletions = onSnapshot(
      query(collection(db, 'completions'), limit(2000)),
      (snapshot) => {
        const loaded: Record<string, TaskCompletionRecord> = {};
        snapshot.forEach((d) => {
          loaded[d.id] = d.data() as TaskCompletionRecord;
        });
        setCompletions(loaded);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'completions');
      }
    );

    return () => {
      unsubTasks();
      unsubMembers();
      unsubCompletions();
    };
  }, [currentUser?.id, currentUser?.status]);

  // Enforce strict isolation: non-admin members NEVER see admin members or admin tasks
  const adminMemberIds = React.useMemo(() => {
    const ids = new Set<string>(['member-1']);
    rawMembers.forEach((m) => {
      if (isMemberAdminRecord(m)) ids.add(m.id);
    });
    return ids;
  }, [rawMembers]);

  const members = React.useMemo(() => {
    if (!currentUser) return [];
    if (currentUser.isAdmin) return rawMembers;
    return rawMembers.filter((m) => !adminMemberIds.has(m.id));
  }, [rawMembers, currentUser, adminMemberIds]);

  const tasks = React.useMemo(() => {
    if (!currentUser) return [];
    if (currentUser.isAdmin) return rawTasks;
    return rawTasks.filter((t) => !adminMemberIds.has(t.assigneeId));
  }, [rawTasks, currentUser, adminMemberIds]);

  const login = async (
    username: string,
    password: string
  ): Promise<{ success: boolean; message?: string }> => {
    const cleanUser = username.trim().toLowerCase();
    if (!cleanUser || !password) {
      return { success: false, message: 'Username and password are required.' };
    }

    try {
      const q = query(
        collection(db, 'users'),
        where('username', '==', cleanUser),
        limit(1)
      );
      const snap = await getDocs(q);
      if (snap.empty) {
        return { success: false, message: 'Invalid username or password.' };
      }

      const found = snap.docs[0].data() as UserAccount & { password?: string };

      let isValid = false;
      if (found.passwordHash) {
        isValid = await verifyPassword(password, found.passwordHash);
      } else if (found.password) {
        isValid = found.password === password;
      }

      if (!isValid) {
        return { success: false, message: 'Invalid username or password.' };
      }

      if (found.status === 'pending') {
        return {
          success: false,
          message:
            'Your account is pending administrator approval. Only approved organization members can sign in.',
        };
      }

      if (found.status === 'rejected') {
        return {
          success: false,
          message: 'This account request was declined by the administrator.',
        };
      }

      const safeSession = sanitizeSessionUser(found);
      setCurrentUser(safeSession);
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(safeSession));

      if (found.isAdmin) {
        setViewMode('individual');
        setSelectedMemberId('all');
      } else {
        setViewMode('individual');
        setSelectedMemberId(found.memberId || 'all');
      }

      return { success: true };
    } catch (err) {
      console.error('Login verification error:', err);
      return {
        success: false,
        message: 'Unable to verify credentials with the database. Please try again.',
      };
    }
  };

  const signUp = async (
    username: string,
    password: string,
    name: string,
    role: string
  ): Promise<{ success: boolean; message: string }> => {
    const cleanUser = username.trim().toLowerCase();
    const cleanName = name.trim();
    const cleanRole = role.trim() || 'Team Member';

    if (!cleanUser || !password || !cleanName) {
      return { success: false, message: 'All required fields must be filled.' };
    }
    if (cleanUser.length < 3 || cleanUser.length > 100) {
      return { success: false, message: 'Username must be between 3 and 100 characters.' };
    }
    if (password.length < 6) {
      return { success: false, message: 'Password must be at least 6 characters.' };
    }

    try {
      const existingSnap = await getDocs(
        query(collection(db, 'users'), where('username', '==', cleanUser), limit(1))
      );
      if (!existingSnap.empty) {
        return { success: false, message: `An account for "${cleanUser}" already exists.` };
      }

      const suffix = `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const newMemberId = `member-${suffix}`;
      const newUserId = `user-${suffix}`;
      const pwHash = await hashPassword(password);

      const newUser: UserAccount = {
        id: newUserId,
        username: cleanUser,
        passwordHash: pwHash,
        name: cleanName.slice(0, 100),
        role: cleanRole.slice(0, 100),
        status: 'pending', // Must be approved by Admin before sign-in or team board visibility
        isAdmin: false,
        memberId: newMemberId,
        createdAt: new Date().toISOString(),
      };

      await setDoc(doc(db, 'users', newUser.id), newUser);
      return {
        success: true,
        message:
          'Registration submitted. Your account is pending administrator approval before you can sign in.',
      };
    } catch (err) {
      console.error('Error signing up:', err);
      return { success: false, message: 'Failed to submit registration. Please try again.' };
    }
  };

  const createApprovedUser = async (input: {
    username: string;
    password: string;
    name: string;
    role: string;
  }): Promise<{ success: boolean; message: string }> => {
    if (!currentUser?.isAdmin) {
      return { success: false, message: 'Administrator permission required.' };
    }
    const cleanUser = input.username.trim().toLowerCase();
    const cleanName = input.name.trim();
    const cleanRole = input.role.trim() || 'Team Member';

    if (!cleanUser || !input.password || !cleanName) {
      return { success: false, message: 'Username, name, and password are required.' };
    }
    if (input.password.length < 6) {
      return { success: false, message: 'Password must be at least 6 characters.' };
    }

    try {
      const existingSnap = await getDocs(
        query(collection(db, 'users'), where('username', '==', cleanUser), limit(1))
      );
      if (!existingSnap.empty) {
        return { success: false, message: `User "${cleanUser}" already exists.` };
      }

      const suffix = `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const newMemberId = `member-${suffix}`;
      const newUserId = `user-${suffix}`;
      const pwHash = await hashPassword(input.password);

      const baseUser: UserAccount = {
        id: newUserId,
        username: cleanUser,
        passwordHash: pwHash,
        name: cleanName.slice(0, 100),
        role: cleanRole.slice(0, 100),
        status: 'pending',
        isAdmin: false,
        memberId: newMemberId,
        createdAt: new Date().toISOString(),
      };

      await setDoc(doc(db, 'users', baseUser.id), baseUser);
      await setDoc(doc(db, 'users', baseUser.id), { ...baseUser, status: 'approved' });
      await setDoc(doc(db, 'members', newMemberId), buildTeamMemberFromUser(baseUser));

      return { success: true, message: `${cleanName} has been added and approved.` };
    } catch (err) {
      console.error('Error creating approved user:', err);
      return { success: false, message: 'Failed to create user in database.' };
    }
  };

  const logout = () => {
    setCurrentUser(null);
    setUsers([]);
    setRawTasks([]);
    setRawMembers([]);
    setCompletions({});
    localStorage.removeItem(AUTH_STORAGE_KEY);
    setViewMode('individual');
  };

  const updateUserStatus = async (userId: string, newStatus: UserStatus) => {
    if (!currentUser?.isAdmin) return;
    try {
      const userRef = doc(db, 'users', userId);
      const snap = await getDoc(userRef);
      if (!snap.exists()) return;
      const targetUser = snap.data() as UserAccount;

      await setDoc(userRef, { ...targetUser, status: newStatus });

      if (newStatus === 'approved' && targetUser.memberId) {
        const memberRef = doc(db, 'members', targetUser.memberId);
        const memberSnap = await getDoc(memberRef);
        if (!memberSnap.exists()) {
          await setDoc(memberRef, buildTeamMemberFromUser(targetUser));
        }
      } else if (newStatus === 'rejected' && !targetUser.isAdmin && targetUser.memberId) {
        const otherUsingMember = users.some(
          (u) => u.id !== userId && u.memberId === targetUser.memberId
        );
        if (!otherUsingMember) {
          await deleteDoc(doc(db, 'members', targetUser.memberId));
        }
      }
    } catch (err) {
      console.error('Failed to update user status:', err);
    }
  };

  const updateUserPassword = async (userId: string, newPassword: string) => {
    if (!currentUser?.isAdmin || newPassword.length < 6) return;
    try {
      const userRef = doc(db, 'users', userId);
      const snap = await getDoc(userRef);
      if (!snap.exists()) return;
      const targetUser = snap.data() as UserAccount;
      const newHash = await hashPassword(newPassword);
      await setDoc(userRef, { ...targetUser, passwordHash: newHash });
    } catch (err) {
      console.error('Failed to update user password:', err);
      throw err;
    }
  };

  const deleteUser = async (userId: string) => {
    if (!currentUser?.isAdmin) return;
    try {
      const targetUser = users.find((u) => u.id === userId);
      if (targetUser?.isAdmin) return;
      await deleteDoc(doc(db, 'users', userId));
      if (targetUser?.memberId) {
        const otherUsingMember = users.some(
          (u) => u.id !== userId && u.memberId === targetUser.memberId
        );
        if (!otherUsingMember) {
          await deleteDoc(doc(db, 'members', targetUser.memberId));
        }
      }
    } catch (err) {
      console.error('Failed to delete user:', err);
    }
  };

  const getCompletionKey = (taskId: string, date: Date) => {
    return `${formatDateKey(date)}_${taskId}`;
  };

  const isTaskCompleted = (taskId: string, date: Date = selectedDate): boolean => {
    const key = getCompletionKey(taskId, date);
    return Boolean(completions[key]?.completed);
  };

  const getTaskCompletion = (taskId: string, date: Date = selectedDate): TaskCompletionRecord | undefined => {
    const key = getCompletionKey(taskId, date);
    return completions[key];
  };

  const getCarryOverDates = (task: Task, date: Date = selectedDate): string[] => {
    return getUncompletedPriorDueDates(task, date, completions);
  };

  const getDueTasksForDate = (date: Date, memberIdFilter?: string): Task[] => {
    const dateKey = formatDateKey(date);
    return tasks.filter((t) => {
      if (memberIdFilter && memberIdFilter !== 'all' && t.assigneeId !== memberIdFilter) {
        return false;
      }
      if (isTaskDueOnDate(t, date)) return true;
      if (completions[`${dateKey}_${t.id}`]?.completed) return true;
      return getUncompletedPriorDueDates(t, date, completions).length > 0;
    });
  };

  const applyTaskCompletionState = async (
    taskId: string,
    date: Date,
    completed: boolean
  ) => {
    if (!currentUser || currentUser.status !== 'approved') return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (!currentUser.isAdmin && task.assigneeId !== currentUser.memberId) return;

    const dateKey = formatDateKey(date);
    const key = `${dateKey}_${taskId}`;
    const existingRecord = completions[key];
    const nowIso = new Date().toISOString();
    const completedByName = currentUser.name || task.assigneeId;

    const batch = writeBatch(db);
    const updates: Record<string, TaskCompletionRecord | null> = {};

    if (completed) {
      const carryOverDates = getUncompletedPriorDueDates(task, date, completions);

      const mainRecord: TaskCompletionRecord = {
        taskId,
        date: dateKey,
        completed: true,
        completedAt: nowIso,
        completedBy: completedByName,
        ...(existingRecord?.bidsCount !== undefined
          ? { bidsCount: existingRecord.bidsCount }
          : {}),
      };
      updates[key] = mainRecord;
      batch.set(doc(db, 'completions', key), mainRecord);

      // Retroactively revert carried-over prior missed days to completed
      carryOverDates.forEach((prevDateKey) => {
        const prevKey = `${prevDateKey}_${taskId}`;
        const prevExisting = completions[prevKey];
        const retroRecord: TaskCompletionRecord = {
          taskId,
          date: prevDateKey,
          completed: true,
          completedAt: nowIso,
          completedBy: completedByName,
          completedVia: dateKey,
          ...(prevExisting?.bidsCount !== undefined
            ? { bidsCount: prevExisting.bidsCount }
            : {}),
        };
        updates[prevKey] = retroRecord;
        batch.set(doc(db, 'completions', prevKey), retroRecord);
      });
    } else {
      if (existingRecord?.bidsCount !== undefined) {
        const preservedRecord: TaskCompletionRecord = {
          taskId,
          date: dateKey,
          completed: false,
          bidsCount: existingRecord.bidsCount,
        };
        updates[key] = preservedRecord;
        batch.set(doc(db, 'completions', key), preservedRecord);
      } else {
        updates[key] = null;
        batch.delete(doc(db, 'completions', key));
      }

      // Revert any prior dates that were only resolved via this date
      Object.entries(completions).forEach(([k, rec]) => {
        if (rec.taskId === taskId && rec.completedVia === dateKey) {
          if (rec.bidsCount !== undefined) {
            const reverted: TaskCompletionRecord = {
              taskId,
              date: rec.date,
              completed: false,
              bidsCount: rec.bidsCount,
            };
            updates[k] = reverted;
            batch.set(doc(db, 'completions', k), reverted);
          } else {
            updates[k] = null;
            batch.delete(doc(db, 'completions', k));
          }
        }
      });
    }

    setCompletions((prev) => {
      const next = { ...prev };
      Object.entries(updates).forEach(([k, val]) => {
        if (val === null) {
          delete next[k];
        } else {
          next[k] = val;
        }
      });
      return next;
    });

    try {
      await batch.commit();
    } catch (err) {
      console.error('Failed to sync completion to cloud:', err);
    }
  };

  const toggleTaskCompletion = async (taskId: string, date: Date = selectedDate) => {
    const dateKey = formatDateKey(date);
    const current = Boolean(completions[`${dateKey}_${taskId}`]?.completed);
    await applyTaskCompletionState(taskId, date, !current);
  };

  const setTaskCompletion = async (taskId: string, date: Date, completed: boolean) => {
    await applyTaskCompletionState(taskId, date, completed);
  };

  const updateTaskBidsCount = async (
    taskId: string,
    date: Date,
    bidsCount: number | undefined
  ) => {
    if (!currentUser || currentUser.status !== 'approved') return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (!currentUser.isAdmin && task.assigneeId !== currentUser.memberId) return;

    const dateKey = formatDateKey(date);
    const key = `${dateKey}_${taskId}`;
    const existingRecord = completions[key];
    const cleanBids =
      bidsCount === undefined || Number.isNaN(bidsCount)
        ? undefined
        : Math.max(0, Math.min(100000, Math.floor(bidsCount)));

    if (existingRecord?.bidsCount === cleanBids) return;

    if (!existingRecord?.completed && cleanBids === undefined) {
      setCompletions((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      try {
        await deleteDoc(doc(db, 'completions', key));
      } catch (err) {
        console.error('Failed to clear bids record:', err);
      }
      return;
    }

    const updatedRecord: TaskCompletionRecord = {
      taskId,
      date: dateKey,
      completed: Boolean(existingRecord?.completed),
      ...(existingRecord?.completedAt ? { completedAt: existingRecord.completedAt } : {}),
      ...(existingRecord?.completedBy ? { completedBy: existingRecord.completedBy } : {}),
      ...(existingRecord?.completedVia ? { completedVia: existingRecord.completedVia } : {}),
      ...(cleanBids !== undefined ? { bidsCount: cleanBids } : {}),
    };

    setCompletions((prev) => ({
      ...prev,
      [key]: updatedRecord,
    }));

    try {
      await setDoc(doc(db, 'completions', key), updatedRecord);
    } catch (err) {
      console.error('Failed to save bids count:', err);
    }
  };

  const markAllForDate = async (date: Date, completed: boolean, memberIdFilter?: string) => {
    if (!currentUser || currentUser.status !== 'approved') return;
    if (!currentUser.isAdmin && memberIdFilter && memberIdFilter !== currentUser.memberId) {
      return;
    }
    const targetFilter = !currentUser.isAdmin ? currentUser.memberId : memberIdFilter;
    const dueTasks = getDueTasksForDate(date, targetFilter);
    const dateKey = formatDateKey(date);
    const nowIso = new Date().toISOString();
    const batch = writeBatch(db);
    const updates: Record<string, TaskCompletionRecord | null> = {};

    dueTasks.forEach((t) => {
      const key = `${dateKey}_${t.id}`;
      const existingRecord = completions[key];
      const byName = currentUser.name || t.assigneeId;

      if (completed) {
        const rec: TaskCompletionRecord = {
          taskId: t.id,
          date: dateKey,
          completed: true,
          completedAt: nowIso,
          completedBy: byName,
          ...(existingRecord?.bidsCount !== undefined
            ? { bidsCount: existingRecord.bidsCount }
            : {}),
        };
        updates[key] = rec;
        batch.set(doc(db, 'completions', key), rec);

        const carryOverDates = getUncompletedPriorDueDates(t, date, completions);
        carryOverDates.forEach((prevDateKey) => {
          const prevKey = `${prevDateKey}_${t.id}`;
          const prevExisting = completions[prevKey];
          const retro: TaskCompletionRecord = {
            taskId: t.id,
            date: prevDateKey,
            completed: true,
            completedAt: nowIso,
            completedBy: byName,
            completedVia: dateKey,
            ...(prevExisting?.bidsCount !== undefined
              ? { bidsCount: prevExisting.bidsCount }
              : {}),
          };
          updates[prevKey] = retro;
          batch.set(doc(db, 'completions', prevKey), retro);
        });
      } else {
        if (existingRecord?.bidsCount !== undefined) {
          const preserved: TaskCompletionRecord = {
            taskId: t.id,
            date: dateKey,
            completed: false,
            bidsCount: existingRecord.bidsCount,
          };
          updates[key] = preserved;
          batch.set(doc(db, 'completions', key), preserved);
        } else {
          updates[key] = null;
          batch.delete(doc(db, 'completions', key));
        }

        Object.entries(completions).forEach(([k, rec]) => {
          if (rec.taskId === t.id && rec.completedVia === dateKey) {
            if (rec.bidsCount !== undefined) {
              const reverted: TaskCompletionRecord = {
                taskId: t.id,
                date: rec.date,
                completed: false,
                bidsCount: rec.bidsCount,
              };
              updates[k] = reverted;
              batch.set(doc(db, 'completions', k), reverted);
            } else {
              updates[k] = null;
              batch.delete(doc(db, 'completions', k));
            }
          }
        });
      }
    });

    setCompletions((prev) => {
      const next = { ...prev };
      Object.entries(updates).forEach(([k, val]) => {
        if (val === null) {
          delete next[k];
        } else {
          next[k] = val;
        }
      });
      return next;
    });

    try {
      await batch.commit();
    } catch (err) {
      console.error('Failed to batch update completions:', err);
    }
  };

  const canModifyTask = (task: Task): boolean => {
    if (!currentUser || currentUser.status !== 'approved') return false;
    if (currentUser.isAdmin) return true;
    return (
      task.createdByRole === 'member' &&
      task.createdByMemberId === currentUser.memberId &&
      task.assigneeId === currentUser.memberId
    );
  };

  const sanitizeTaskForCloud = (task: Task): Task => {
    const cleanRecurrence: Task['recurrence'] = {
      type: task.recurrence.type,
      ...(task.recurrence.type === 'once' && task.recurrence.specificDate
        ? { specificDate: task.recurrence.specificDate }
        : {}),
      ...(task.recurrence.daysOfWeek && task.recurrence.daysOfWeek.length > 0
        ? { daysOfWeek: task.recurrence.daysOfWeek }
        : {}),
      ...(task.recurrence.weekOfMonth !== undefined
        ? { weekOfMonth: task.recurrence.weekOfMonth }
        : {}),
    };
    return {
      ...task,
      description: task.description ?? '',
      priority: task.priority ?? 'normal',
      recurrence: cleanRecurrence,
      ...(task.createdByRole ? { createdByRole: task.createdByRole } : {}),
      ...(task.createdByMemberId ? { createdByMemberId: task.createdByMemberId } : {}),
    };
  };

  const addTask = (taskInput: Omit<Task, 'id' | 'createdAt'>): Task => {
    const isAdmin = Boolean(currentUser?.isAdmin);
    const enforcedAssigneeId = isAdmin
      ? taskInput.assigneeId
      : currentUser?.memberId || taskInput.assigneeId;

    const newTask = sanitizeTaskForCloud({
      ...taskInput,
      assigneeId: enforcedAssigneeId,
      createdByRole: isAdmin ? 'admin' : 'member',
      createdByMemberId: currentUser?.memberId || enforcedAssigneeId,
      id: `task-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      createdAt: new Date().toISOString(),
    });

    if (!currentUser || currentUser.status !== 'approved') {
      return newTask;
    }

    setRawTasks((prev) => [newTask, ...prev]);

    setDoc(doc(db, 'tasks', newTask.id), newTask).catch((err) =>
      console.error('Failed to create task in cloud:', err)
    );

    return newTask;
  };

  const addMultipleTasks = async (tasksInput: Omit<Task, 'id' | 'createdAt'>[]): Promise<number> => {
    if (!currentUser?.isAdmin || tasksInput.length === 0) return 0;

    const now = Date.now();
    const createdAt = new Date().toISOString();
    const newTasks: Task[] = tasksInput.map((taskInput, idx) =>
      sanitizeTaskForCloud({
        ...taskInput,
        createdByRole: 'admin',
        createdByMemberId: currentUser.memberId,
        id: `task-${now}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
        createdAt,
      })
    );

    setRawTasks((prev) => [...newTasks, ...prev]);

    try {
      const chunkSize = 450;
      for (let i = 0; i < newTasks.length; i += chunkSize) {
        const chunk = newTasks.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        chunk.forEach((t) => {
          batch.set(doc(db, 'tasks', t.id), t);
        });
        await batch.commit();
      }
    } catch (err) {
      console.error('Failed to batch create tasks in cloud:', err);
      throw err;
    }

    return newTasks.length;
  };

  const updateTask = (updated: Task) => {
    const existing = rawTasks.find((t) => t.id === updated.id);
    if (!existing || !canModifyTask(existing)) return;

    const clean = sanitizeTaskForCloud({
      ...updated,
      assigneeId: currentUser?.isAdmin ? updated.assigneeId : existing.assigneeId,
      createdByRole: existing.createdByRole,
      createdByMemberId: existing.createdByMemberId,
    });
    setRawTasks((prev) => prev.map((t) => (t.id === clean.id ? clean : t)));
    setDoc(doc(db, 'tasks', clean.id), clean).catch((err) =>
      console.error('Failed to update task in cloud:', err)
    );
  };

  const deleteTask = async (taskId: string) => {
    const existing = rawTasks.find((t) => t.id === taskId);
    if (!existing || !canModifyTask(existing)) return;

    setRawTasks((prev) => prev.filter((t) => t.id !== taskId));
    setCompletions((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((k) => {
        if (k.endsWith(`_${taskId}`)) {
          delete next[k];
        }
      });
      return next;
    });

    try {
      await deleteDoc(doc(db, 'tasks', taskId));
    } catch (err) {
      console.error('Failed to delete task in cloud:', err);
    }
  };

  const addMember = (memberInput: Omit<TeamMember, 'id'>): TeamMember => {
    const newMember: TeamMember = {
      ...memberInput,
      id: `member-${Date.now()}`,
    };
    setRawMembers((prev) => [...prev, newMember]);
    setDoc(doc(db, 'members', newMember.id), newMember).catch((err) =>
      console.error('Failed to add member in cloud:', err)
    );
    return newMember;
  };

  const resetToDemo = async () => {
    if (!currentUser?.isAdmin) return;
    try {
      // Clear only tasks and completions while preserving approved organization users and members
      for (const colName of ['tasks', 'completions']) {
        const docsSnap = await getDocs(collection(db, colName));
        if (!docsSnap.empty) {
          const docs = docsSnap.docs;
          for (let i = 0; i < docs.length; i += 400) {
            const batch = writeBatch(db);
            docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
            await batch.commit();
          }
        }
      }

      setRawTasks([]);
      setCompletions({});
      setSelectedDate(new Date());
      setSelectedMemberId('all');
    } catch (err) {
      console.error('Failed to reset tasks in cloud database:', err);
    }
  };

  return (
    <TaskContext.Provider
      value={{
        currentUser,
        users,
        tasks,
        members,
        completions,
        selectedDate,
        setSelectedDate,
        viewMode,
        setViewMode,
        selectedMemberId,
        setSelectedMemberId,
        toggleTaskCompletion,
        setTaskCompletion,
        updateTaskBidsCount,
        markAllForDate,
        addTask,
        addMultipleTasks,
        updateTask,
        deleteTask,
        canModifyTask,
        addMember,
        resetToDemo,
        getDueTasksForDate,
        getCarryOverDates,
        isTaskCompleted,
        getTaskCompletion,
        isTaskModalOpen,
        setIsTaskModalOpen,
        isBulkModalOpen,
        setIsBulkModalOpen,
        editingTask,
        setEditingTask,
        isCloudSynced,
        login,
        signUp,
        logout,
        updateUserStatus,
        updateUserPassword,
        createApprovedUser,
        deleteUser,
      }}
    >
      {children}
    </TaskContext.Provider>
  );
};

export function useTasks() {
  const context = useContext(TaskContext);
  if (!context) {
    throw new Error('useTasks must be used within a TaskProvider');
  }
  return context;
}
