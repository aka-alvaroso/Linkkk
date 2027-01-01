/**
 * RulesManager Component
 * Manages all rules for a link with drag & drop, inline editing, and unified save
 */

import React, { useEffect, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { LinkRule } from './LinkRule';
import Button from '../ui/Button/Button';
import { TbPlus, TbRocket, TbCube } from 'react-icons/tb';
import { useLinkRules } from '@/app/hooks';
import { useLinkRulesStore } from '@/app/stores/linkRulesStore';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { LinkRule as LinkRuleType, RuleCondition, UpdateRuleDTO, RedirectSettings, PasswordGateSettings, QueryParamValue } from '@/app/types/linkRules';
import { useAuth } from '@/app/hooks';
import { PLAN_LIMITS } from '@/app/constants/limits';
import { useTranslations } from 'next-intl';
import { ruleErrorKey } from '@/app/utils/ruleErrors';

interface RulesManagerProps {
  shortUrl: string;
  onRulesChange?: (
    hasChanges: boolean,
    saveRules: () => Promise<void>,
    cancelRules: () => void
  ) => void;
}

// Sortable wrapper for LinkRule
function SortableLinkRule(props: {
  rule: LinkRuleType;
  priority: number;
  onChange: (rule: LinkRuleType) => void;
  onDelete: () => void;
  maxConditions: number | null;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: props.rule.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1
  };

  return (
    <div ref={setNodeRef} style={style}>
      <LinkRule
        rule={props.rule}
        priority={props.priority}
        onChange={props.onChange}
        onDelete={props.onDelete}
        maxConditions={props.maxConditions}
        isExpanded={props.isExpanded}
        onToggleExpand={props.onToggleExpand}
        dragHandleProps={{ ...attributes, ...listeners }}
      />
    </div>
  );
}

export function RulesManager({ shortUrl, onRulesChange }: RulesManagerProps) {
  const t = useTranslations('RulesManager');
  const { isLoading, error, fetchRules, createRule, updateRule, deleteRule } = useLinkRules();
  const { isGuest, user } = useAuth();

  const [originalRules, setOriginalRules] = useState<LinkRuleType[]>([]);
  const [localRules, setLocalRules] = useState<LinkRuleType[]>([]);
  const [expandedRuleId, setExpandedRuleId] = useState<number | null>(null);

  // Get limits based on user type
  const limits = isGuest
    ? PLAN_LIMITS.guest
    : user?.role === 'PRO'
      ? PLAN_LIMITS.pro
      : PLAN_LIMITS.user;

  // Drag & drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates
    })
  );

  // Convert conditions from backend format (array) to UI format (string for countries)
  const normalizeConditionsForUI = (conditions: RuleCondition[]) => {
    // If no conditions, add "always" condition for UI
    if (conditions.length === 0) {
      return [{ field: 'always' as const, operator: 'equals' as const, value: true }];
    }

    return conditions.map(condition => {
      if (condition.field === 'country' && Array.isArray(condition.value)) {
        return { ...condition, value: condition.value.join(', ') };
      }
      if (condition.field === 'ip' && Array.isArray(condition.value)) {
        return { ...condition, value: condition.value.join(', ') };
      }
      if (condition.field === 'query_param' && typeof condition.value === 'object' && condition.value !== null && 'key' in condition.value && Array.isArray(condition.value.value)) {
        return { ...condition, value: { ...condition.value, value: condition.value.value.join(', ') } };
      }
      if (condition.field === 'date' && typeof condition.value === 'string') {
        // Convert UTC ISO string to local datetime-local format (YYYY-MM-DDTHH:mm)
        const d = new Date(condition.value);
        if (!isNaN(d.getTime())) {
          const pad = (n: number) => String(n).padStart(2, '0');
          const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
          return { ...condition, value: local };
        }
      }
      return condition;
    });
  };

  // Rules as last saved on the server, in UI format and evaluation order
  const readSavedRules = (): LinkRuleType[] =>
    [...useLinkRulesStore.getState().rules]
      .sort((a, b) => a.priority - b.priority)
      .map(rule => ({
        ...rule,
        conditions: normalizeConditionsForUI(rule.conditions)
      }));

  // Fetch rules on mount. The local copy is taken from the store only here and
  // at the end of a save: syncing on every store change would overwrite what
  // the user is editing whenever a save succeeds only in part.
  useEffect(() => {
    if (!shortUrl) return;
    let cancelled = false;
    fetchRules(shortUrl).then(() => {
      if (cancelled || useLinkRulesStore.getState().error) return;
      const saved = readSavedRules();
      setOriginalRules(saved);
      setLocalRules(saved);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortUrl, fetchRules]);

  // Detect changes
  const hasChanges = JSON.stringify(originalRules) !== JSON.stringify(localRules);

  // Validate a single rule
  const validateRule = (rule: LinkRuleType): string | null => {
    // Validate action settings based on type
    switch (rule.actionType) {
      case 'redirect':
        const url = (rule.actionSettings as RedirectSettings).url;
        if (!url || url.trim() === '') {
          return t('errorRedirectRequired');
        }
        // Check if it's a valid URL or template variable
        if (!url.includes('{{') && !url.startsWith('http://') && !url.startsWith('https://')) {
          return t('errorRedirectInvalid');
        }
        break;
      case 'password_gate':
        const passwordHash = (rule.actionSettings as PasswordGateSettings).passwordHash;
        if (!passwordHash || passwordHash.trim() === '') {
          return t('errorPasswordRequired');
        }
        break;
      // block_access and notify have optional settings
    }

    // Validate conditions
    for (const condition of rule.conditions) {
      if (condition.field === 'country') {
        const value = typeof condition.value === 'string'
          ? condition.value
          : Array.isArray(condition.value)
            ? condition.value.join(',')
            : '';
        if (!value || value.trim() === '') {
          return t('errorCountryRequired');
        }
      } else if (condition.field === 'ip') {
        if (!condition.value || (condition.value as string).trim() === '') {
          return t('errorIpRequired');
        }
      } else if (condition.field === 'query_param') {
        const param = condition.value as QueryParamValue;
        const text = Array.isArray(param?.value) ? param.value.join(',') : param?.value ?? '';
        if (!param?.key || param.key.trim() === '' || text.trim() === '') {
          return t('errorQueryParamRequired');
        }
      }
    }

    return null;
  };

  // Process conditions to convert country string to array and filter "always"
  const processConditions = (conditions: RuleCondition[]) => {
    return conditions
      .filter(condition => condition.field !== 'always') // Remove "always" conditions (frontend-only)
      .map(condition => {
        if (condition.field === 'country' && typeof condition.value === 'string') {
          // Convert comma-separated string to array
          const countries = condition.value
            .split(',')
            .map((c: string) => c.trim())
            .filter((c: string) => c.length > 0);
          return { ...condition, value: countries };
        }
        if (condition.field === 'ip' && (condition.operator === 'in' || condition.operator === 'not_in') && typeof condition.value === 'string') {
          // Convert comma-separated IPs / CIDR ranges to array
          const ips = condition.value
            .split(',')
            .map((c: string) => c.trim())
            .filter((c: string) => c.length > 0);
          return { ...condition, value: ips };
        }
        if (condition.field === 'query_param' && typeof condition.value === 'object' && condition.value !== null && 'key' in condition.value) {
          const param = condition.value as QueryParamValue;
          const raw = Array.isArray(param.value) ? param.value.join(',') : param.value;
          const isList = condition.operator === 'in' || condition.operator === 'not_in';
          // in / not_in take a list (comma-separated in the UI); the rest a single trimmed value
          return {
            ...condition,
            value: {
              key: param.key.trim(),
              value: isList
                ? raw.split(',').map((v: string) => v.trim()).filter((v: string) => v.length > 0)
                : raw.trim(),
            },
          };
        }
        if (condition.field === 'date' && typeof condition.value === 'string') {
          // Convert local datetime-local to UTC ISO string
          return { ...condition, value: new Date(condition.value).toISOString() };
        }
        return condition;
      });
  };

  // Save callback
  const saveRules = useCallback(async () => {
    // What is on screen, with each entry swapped for the server's version as it is saved
    const working = [...localRules];
    let started = false;
    let sending = 0;
    const markSaved = (index: number, savedId: number) => {
      const saved = readSavedRules().find(r => r.id === savedId);
      if (!saved) return;
      const previousId = working[index].id;
      if (previousId !== savedId) {
        setExpandedRuleId(current => (current === previousId ? savedId : current));
      }
      working[index] = saved;
    };

    try {
      // Validate limits. Rules and conditions already over a limit (kept after
      // a PRO plan ended) stay editable as long as the edit does not add to
      // them, so the owner can still change the destination of a printed QR.
      if (
        limits.rulesPerLink !== null &&
        localRules.length > limits.rulesPerLink &&
        localRules.length > originalRules.length
      ) {
        throw new Error(t('errorMaxRules', { count: limits.rulesPerLink, plural: limits.rulesPerLink === 1 ? t('rule') : t('rules') }));
      }

      // Validate all rules before saving
      for (let i = 0; i < localRules.length; i++) {
        const rule = localRules[i];

        // Validate conditions limit
        const savedConditionCount = originalRules.find(r => r.id === rule.id)?.conditions.length ?? 0;
        if (
          limits.conditionsPerRule !== null &&
          rule.conditions.length > limits.conditionsPerRule &&
          rule.conditions.length > savedConditionCount
        ) {
          throw new Error(t('errorMaxConditions', { ruleNumber: i + 1, count: limits.conditionsPerRule, plural: limits.conditionsPerRule === 1 ? t('condition') : t('conditions') }));
        }

        const error = validateRule(rule);
        if (error) {
          throw new Error(t('errorRulePrefix', { ruleNumber: i + 1, error }));
        }
      }

      started = true;

      // Update all modified rules
      for (let i = 0; i < localRules.length; i++) {
        const localRule = localRules[i];
        sending = i + 1;
        const originalRule = originalRules.find(r => r.id === localRule.id);
        if (!originalRule) {
          // New rule (created locally)
          const created = await createRule(shortUrl, {
            name: localRule.name || undefined,
            priority: localRule.priority,
            enabled: localRule.enabled,
            match: localRule.match,
            conditions: processConditions(localRule.conditions),
            action: {
              type: localRule.actionType,
              settings: localRule.actionSettings
            },
            ...(localRule.elseActionType && {
              elseAction: {
                type: localRule.elseActionType,
                settings: localRule.elseActionSettings!
              }
            })
          });
          markSaved(i, created.id);
        } else if (JSON.stringify(originalRule) !== JSON.stringify(localRule)) {
          // Modified rule
          const updatePayload: UpdateRuleDTO = {
            name: localRule.name,
            priority: localRule.priority,
            enabled: localRule.enabled,
            match: localRule.match,
            conditions: processConditions(localRule.conditions),
            action: {
              type: localRule.actionType,
              settings: localRule.actionSettings
            }
          };

          // Only include elseAction if it changed from original
          if (localRule.elseActionType !== originalRule.elseActionType ||
            JSON.stringify(localRule.elseActionSettings) !== JSON.stringify(originalRule.elseActionSettings)) {
            updatePayload.elseAction = localRule.elseActionType ? {
              type: localRule.elseActionType,
              settings: localRule.elseActionSettings!
            } : null; // Send null to remove elseAction
          }

          await updateRule(shortUrl, localRule.id, updatePayload);
          markSaved(i, localRule.id);
        }
      }

      // Delete removed rules
      for (const originalRule of originalRules) {
        if (!localRules.find(r => r.id === originalRule.id)) {
          await deleteRule(shortUrl, originalRule.id);
        }
      }

      // Everything saved: screen and saved state are the same again
      const saved = readSavedRules();
      setOriginalRules(saved);
      setLocalRules(saved);
    } catch (err) {
      console.error('Failed to save rules:', err);
      if (started) {
        // Some requests may have gone through. Keep the user's edits on screen and
        // compare them against what the server really has, so the save bar stays
        // and a retry only sends what is still pending.
        setOriginalRules(readSavedRules());
        setLocalRules(working);
      }
      const reason = ruleErrorKey(err);
      if (reason) {
        const message = t('errorRulePrefix', { ruleNumber: sending, error: t(reason) });
        useLinkRulesStore.getState().setError(message);
        throw new Error(message);
      }
      throw err;
    }
  }, [localRules, originalRules, shortUrl, createRule, updateRule, deleteRule, limits, t]);

  // Cancel callback
  const cancelRules = useCallback(() => {
    setLocalRules(originalRules);
    // A failed save leaves its error in the store; discarding the edits makes it stale
    useLinkRulesStore.getState().setError(null);
  }, [originalRules]);

  // Notify parent of changes
  useEffect(() => {
    if (onRulesChange) {
      onRulesChange(hasChanges, saveRules, cancelRules);
    }
  }, [hasChanges, saveRules, cancelRules, onRulesChange]);

  // Handle drag end
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (over && active.id !== over.id) {
      setLocalRules((rules) => {
        const oldIndex = rules.findIndex(r => r.id === active.id);
        const newIndex = rules.findIndex(r => r.id === over.id);
        const newOrder = arrayMove(rules, oldIndex, newIndex);

        // Update priorities
        return newOrder.map((rule, index) => ({
          ...rule,
          priority: index
        }));
      });
    }
  };

  // Add new rule - adds directly to list expanded
  const handleAddRule = () => {
    const newId = Date.now(); // Temporary ID
    const newRule: LinkRuleType = {
      id: newId,
      priority: localRules.length,
      enabled: true,
      match: 'AND',
      conditions: [{ field: 'always', operator: 'equals', value: true }],
      actionType: 'redirect',
      actionSettings: { url: '' },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    setLocalRules([...localRules, newRule]);
    setExpandedRuleId(newId); // Expand the new rule
  };

  // Handle rule change (inline editing)
  const handleRuleChange = (ruleId: number, updatedRule: LinkRuleType) => {
    setLocalRules(localRules.map(r => r.id === ruleId ? updatedRule : r));
  };

  // Delete rule
  const handleDeleteRule = (ruleId: number) => {
    setLocalRules(localRules.filter(r => r.id !== ruleId));
  };

  // Loading state
  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-black text-dark flex items-center gap-2">
            <TbRocket size={24} />
            {t('linkRules')}
          </h3>
        </div>
        <div className="flex items-center justify-center py-12">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className='flex items-center justify-between'>
        <div className='flex items-center gap-2'>
          <TbRocket size={22} />
          <span className='text-xl font-black italic'>{t('linkRules')}</span>
          <span className='text-xs text-dark/70'>
            ({localRules.length}/{limits.rulesPerLink ?? '∞'})
          </span>
        </div>
      </div>

      {/* Error Message */}
      {error && (
        <div role="alert" className="p-4 bg-danger/10 border border-danger rounded-2xl">
          <div className="flex items-center gap-2 text-dark text-sm">
            <svg className="w-5 h-5 shrink-0 text-danger" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>{t('errorRules', { error })}</span>
          </div>
        </div>
      )}

      {/* Rules List with Drag & Drop */}
      {localRules.length > 0 ? (
        <>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={localRules.map(r => r.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-3">
                <AnimatePresence mode="popLayout">
                  {localRules.map((rule, index) => (
                    <SortableLinkRule
                      key={rule.id}
                      rule={rule}
                      priority={index + 1}
                      onChange={(updatedRule) => handleRuleChange(rule.id, updatedRule)}
                      onDelete={() => handleDeleteRule(rule.id)}
                      maxConditions={limits.conditionsPerRule}
                      isExpanded={expandedRuleId === rule.id}
                      onToggleExpand={() => setExpandedRuleId(expandedRuleId === rule.id ? null : rule.id)}
                    />
                  ))}
                </AnimatePresence>
              </div>
            </SortableContext>
          </DndContext>

          {/* Add rule button */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1, duration: 0.3, ease: 'easeOut' }}
          >
            <Button
              variant="solid"
              size="md"
              rounded="2xl"
              leftIcon={<TbPlus size={20} />}
              onClick={handleAddRule}
              disabled={limits.rulesPerLink !== null && localRules.length >= limits.rulesPerLink}
              className="bg-primary text-dark hover:bg-primary hover:shadow-[4px_4px_0_var(--color-dark)] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:shadow-none"
              title={limits.rulesPerLink !== null && localRules.length >= limits.rulesPerLink ? t('maxRulesTitle', { count: limits.rulesPerLink, plural: limits.rulesPerLink === 1 ? t('rule') : t('rules') }) : ''}
            >
              {t('addRule')}
            </Button>
          </motion.div>

          {/* Info Message */}
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.15, duration: 0.3, ease: 'easeOut' }}
            className='text-xs text-dark/70 text-center'
          >
            {t('rulesEvaluationNote')}
          </motion.p>
        </>
      ) : (
        /* Empty State */
        <div className='flex flex-col items-center justify-center gap-4'>
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.05, duration: 0.3, ease: 'easeOut' }}
          >
            <TbCube size={64} className="text-dark/15" />
          </motion.div>
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1, duration: 0.3, ease: 'easeOut' }}
          >
            <Button
              variant="solid"
              size="lg"
              rounded="2xl"
              leftIcon={<TbPlus size={20} />}
              onClick={handleAddRule}
              className="bg-primary text-dark hover:bg-primary hover:shadow-[4px_4px_0_var(--color-dark)] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:shadow-none"
            >
              {t('createFirstRule')}
            </Button>
          </motion.div>
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.15, duration: 0.3, ease: 'easeOut' }}
            className='text-xs text-dark/70 text-center'
          >
            {t('rulesEvaluationNote')}
          </motion.p>
        </div>
      )}
    </div>
  );
}
