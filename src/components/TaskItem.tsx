import React, { useState, useEffect, useRef } from 'react';
import { Task, TeamMember } from '../types';
import { useTasks } from '../context/TaskContext';
import { formatDateKey, getRecurrenceLabel, parseDateKey } from '../utils/dateUtils';
import { Check, Clock, Edit2, AlertCircle, Trash2, Lock } from 'lucide-react';

interface TaskItemProps {
  task: Task;
  member?: TeamMember;
  date: Date;
  onEdit?: (task: Task) => void;
  onDelete?: (task: Task) => void;
  minimal?: boolean;
  readOnly?: boolean;
}

function formatShortDate(dateKey: string): string {
  const d = parseDateKey(dateKey);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const TaskItem: React.FC<TaskItemProps> = ({
  task,
  member,
  date,
  onEdit,
  onDelete,
  minimal = false,
  readOnly = false,
}) => {
  const {
    isTaskCompleted,
    toggleTaskCompletion,
    getTaskCompletion,
    getCarryOverDates,
    updateTaskBidsCount,
  } = useTasks();

  const completed = isTaskCompleted(task.id, date);
  const completionData = getTaskCompletion(task.id, date);
  const carryOverDates = getCarryOverDates(task, date);
  const recurrenceLabel = getRecurrenceLabel(task.recurrence);
  const isBidding = task.category.trim().toLowerCase() === 'bidding';

  const [bidsInput, setBidsInput] = useState<string>(
    completionData?.bidsCount !== undefined ? String(completionData.bidsCount) : ''
  );
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setBidsInput(
      completionData?.bidsCount !== undefined ? String(completionData.bidsCount) : ''
    );
  }, [completionData?.bidsCount, task.id, formatDateKey(date)]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const commitBidsValue = (rawVal: string) => {
    if (readOnly || !isBidding) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const trimmed = rawVal.trim();
    if (trimmed === '') {
      updateTaskBidsCount(task.id, date, undefined);
      return;
    }
    const parsed = parseInt(trimmed, 10);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      updateTaskBidsCount(task.id, date, parsed);
    }
  };

  const handleBidsChange = (val: string) => {
    if (readOnly || !isBidding) return;
    // Allow digits only
    const cleaned = val.replace(/[^\d]/g, '').slice(0, 5);
    setBidsInput(cleaned);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      commitBidsValue(cleaned);
    }, 700);
  };

  const formattedCompletedTime = completionData?.completedAt
    ? new Date(completionData.completedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  const handleToggle = () => {
    if (readOnly) return;
    toggleTaskCompletion(task.id, date);
  };

  const carryOverLabel =
    !completed && carryOverDates.length > 0
      ? carryOverDates.length === 1
        ? `From ${formatShortDate(carryOverDates[0])}`
        : `From ${formatShortDate(carryOverDates[0])} (+${carryOverDates.length - 1}d)`
      : null;

  const completedViaLabel =
    completed && completionData?.completedVia
      ? `Done ${formatShortDate(completionData.completedVia)}`
      : null;

  const renderBidsBox = () => {
    if (!isBidding) return null;
    if (readOnly) {
      return (
        <span className="text-[11px] font-mono tabular-nums font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded whitespace-nowrap shrink-0">
          Bids: {completionData?.bidsCount ?? 0}
        </span>
      );
    }

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-md px-2 py-0.5 shrink-0"
      >
        <label
          htmlFor={`bids-${task.id}-${formatDateKey(date)}`}
          className="text-[11px] font-semibold text-slate-600 whitespace-nowrap cursor-pointer"
        >
          Bids:
        </label>
        <input
          id={`bids-${task.id}-${formatDateKey(date)}`}
          type="text"
          inputMode="numeric"
          placeholder="0"
          value={bidsInput}
          onChange={(e) => handleBidsChange(e.target.value)}
          onBlur={() => commitBidsValue(bidsInput)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            }
          }}
          aria-label="Number of bids submitted"
          className="w-12 text-xs font-mono tabular-nums font-semibold text-slate-900 bg-white border border-slate-200 rounded px-1.5 py-0.5 text-center focus:outline-hidden focus:border-orange-500"
        />
      </div>
    );
  };

  // Minimal one-liner layout for member-only checklist view
  if (minimal) {
    return (
      <div
        onClick={readOnly ? undefined : handleToggle}
        className={`group flex items-center justify-between gap-3 px-4 py-3 rounded-xl border transition-all duration-150 ${
          readOnly ? 'cursor-default' : 'cursor-pointer'
        } ${
          completed
            ? 'bg-slate-50/80 border-slate-200 text-slate-400'
            : readOnly
            ? 'bg-slate-50/40 border-slate-200 text-slate-800'
            : 'bg-white border-slate-200 hover:border-orange-300 hover:shadow-xs text-slate-900'
        }`}
      >
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <button
            type="button"
            role="checkbox"
            aria-checked={completed}
            aria-disabled={readOnly}
            disabled={readOnly}
            title={readOnly ? 'View only — you cannot mark teammate tasks' : undefined}
            onClick={(e) => {
              e.stopPropagation();
              handleToggle();
            }}
            className={`w-5 h-5 rounded-md flex items-center justify-center transition-all shrink-0 border ${
              readOnly ? 'cursor-not-allowed' : 'cursor-pointer'
            } ${
              completed
                ? readOnly
                  ? 'bg-emerald-600/80 border-emerald-600/80 text-white'
                  : 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : readOnly
                ? 'bg-slate-100 border-slate-200 text-slate-300'
                : 'bg-white border-slate-300 hover:border-orange-500 group-hover:border-orange-500'
            }`}
          >
            {completed && <Check className="w-3.5 h-3.5 stroke-[3]" />}
          </button>

          <span
            className={`text-sm tracking-tight truncate transition-colors ${
              completed ? 'line-through text-slate-400 font-normal' : 'font-semibold text-slate-900'
            }`}
            title={task.title}
          >
            {task.title}
          </span>
        </div>

        <div className="shrink-0 flex items-center gap-2.5 flex-wrap justify-end">
          {member && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 whitespace-nowrap">
              <span
                className={`w-4 h-4 rounded-full text-[9px] flex items-center justify-center font-bold ${member.color.bg} ${member.color.text}`}
              >
                {member.initials}
              </span>
              <span>{member.name}</span>
            </span>
          )}
          {carryOverLabel && (
            <span className="text-[11px] font-medium text-amber-700 whitespace-nowrap">
              {carryOverLabel}
            </span>
          )}
          {completedViaLabel && (
            <span className="text-[11px] font-medium text-emerald-700 whitespace-nowrap">
              {completedViaLabel}
            </span>
          )}
          {renderBidsBox()}
          {task.priority === 'high' ? (
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border whitespace-nowrap ${
                completed
                  ? 'text-slate-400 bg-slate-100 border-slate-200'
                  : 'text-amber-700 bg-amber-50 border-amber-200'
              }`}
            >
              <AlertCircle className="w-3 h-3" />
              High Priority
            </span>
          ) : (
            <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
              Normal
            </span>
          )}
          {readOnly && (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 whitespace-nowrap"
              title="You can view teammate tasks, but cannot modify or check them"
            >
              <Lock className="w-3 h-3" />
              View only
            </span>
          )}
          {!readOnly && (onEdit || onDelete) && (
            <div className="flex items-center gap-0.5 pl-1">
              {onEdit && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(task);
                  }}
                  className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded transition-colors cursor-pointer"
                  title="Edit my task"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(task);
                  }}
                  className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors cursor-pointer"
                  title="Delete my task"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={readOnly ? undefined : handleToggle}
      className={`group relative flex items-start gap-3.5 p-4 rounded-xl border transition-all duration-150 ${
        readOnly ? 'cursor-default' : 'cursor-pointer'
      } ${
        completed
          ? 'bg-slate-50/80 border-slate-200 text-slate-500'
          : readOnly
          ? 'bg-slate-50/40 border-slate-200 text-slate-800'
          : 'bg-white border-slate-200 hover:border-orange-300 hover:shadow-xs text-slate-900'
      }`}
    >
      {/* Interactive Checkbox */}
      <button
        type="button"
        role="checkbox"
        aria-checked={completed}
        aria-disabled={readOnly}
        disabled={readOnly}
        title={readOnly ? 'View only — you cannot mark teammate tasks' : undefined}
        onClick={(e) => {
          e.stopPropagation();
          handleToggle();
        }}
        className={`mt-0.5 w-5 h-5 rounded-md flex items-center justify-center transition-all shrink-0 border ${
          readOnly ? 'cursor-not-allowed' : 'cursor-pointer'
        } ${
          completed
            ? readOnly
              ? 'bg-emerald-600/80 border-emerald-600/80 text-white'
              : 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
            : readOnly
            ? 'bg-slate-100 border-slate-200 text-slate-300'
            : 'bg-white border-slate-300 hover:border-orange-500 group-hover:border-orange-500'
        }`}
      >
        {completed && <Check className="w-3.5 h-3.5 stroke-[3]" />}
      </button>

      {/* Main Task Information */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`text-sm font-semibold tracking-tight transition-colors ${
                completed ? 'line-through text-slate-400 font-normal' : 'text-slate-900'
              }`}
            >
              {task.title}
            </span>

            {task.priority === 'high' && !completed && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                <AlertCircle className="w-3 h-3" />
                High
              </span>
            )}
          </div>

          {renderBidsBox()}
        </div>

        {task.description && (
          <p
            className={`text-xs mt-1 leading-relaxed line-clamp-2 ${
              completed ? 'text-slate-400' : 'text-slate-600'
            }`}
          >
            {task.description}
          </p>
        )}

        {/* Unboxed Metadata Line with typographic separators */}
        <div className="flex items-center flex-wrap gap-2 text-xs text-slate-500 mt-2 font-medium">
          {member && (
            <>
              <span className="flex items-center gap-1.5">
                <span
                  className={`w-4 h-4 rounded-full text-[10px] flex items-center justify-center font-bold ${member.color.bg} ${member.color.text}`}
                >
                  {member.initials}
                </span>
                <span className="text-slate-700">{member.name}</span>
              </span>

              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
            </>
          )}

          <span>{task.category}</span>

          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-500">{recurrenceLabel}</span>

          {carryOverLabel && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="text-amber-700 text-[11px] font-semibold">{carryOverLabel}</span>
            </>
          )}

          {completedViaLabel && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="text-emerald-700 text-[11px] font-semibold">
                {completedViaLabel}
              </span>
            </>
          )}

          {completed && formattedCompletedTime && !completedViaLabel && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="flex items-center gap-1 text-emerald-700 font-mono text-[11px]">
                <Clock className="w-3 h-3" />
                Done at {formattedCompletedTime}
              </span>
            </>
          )}

          {readOnly && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="inline-flex items-center gap-1 text-slate-400 text-[11px]">
                <Lock className="w-3 h-3" />
                View only
              </span>
            </>
          )}
        </div>
      </div>

      {/* Quick Edit & Delete affordances */}
      {!readOnly && (onEdit || onDelete) && (
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {onEdit && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(task);
              }}
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-all cursor-pointer"
              title="Edit task schedule"
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(task);
              }}
              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-all cursor-pointer"
              title="Delete task"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};
