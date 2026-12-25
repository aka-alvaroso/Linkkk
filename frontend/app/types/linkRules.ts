/**
 * Link Rules Types
 * Simple and clear type definitions for link rules functionality
 */

// ===== ENUMS =====

export type MatchType = 'AND' | 'OR';

export type FieldType =
  | 'always'       // Always execute (no condition)
  | 'country'      // Country code (ES, US, FR, etc)
  | 'device'       // Device type
  | 'ip'           // IP address
  | 'is_bot'       // Bot detection
  | 'is_vpn'       // VPN detection
  | 'is_datacenter'// Hosting / cloud IP detection
  | 'burst'        // Same IP hitting several of the owner's links in a short time
  | 'date'         // Date/time
  | 'access_count' // Number of accesses
  | 'query_param'; // A query param of the access URL (e.g. utm_source)

export type OperatorType =
  | 'equals'       // field === value
  | 'not_equals'   // field !== value
  | 'in'           // value includes field (for arrays)
  | 'not_in'       // value doesn't include field
  | 'greater_than' // field > value
  | 'less_than'    // field < value
  | 'before'       // date before
  | 'after'        // date after
  | 'contains'     // string contains
  | 'not_contains';// string doesn't contain

export type ActionType =
  | 'redirect'      // Redirect to URL
  | 'block_access'  // Block access with message
  | 'password_gate' // Require password
  | 'notify';       // Send notification

export type DeviceType = 'mobile' | 'tablet' | 'desktop';

// ===== VALUE TYPES =====

export interface BurstValue {
  links: number;   // distinct links requested (min 2)
  seconds: number; // window in seconds (max 300)
}

export interface QueryParamValue {
  key: string;                // param name, e.g. utm_source
  value: string | string[];   // expected value; a list (comma-separated in the UI) for in / not_in
}

export type ConditionValue =
  | string         // For: ip, date (ISO string)
  | string[]       // For: country codes (e.g., ['ES', 'US'])
  | number         // For: access_count
  | BurstValue     // For: burst
  | QueryParamValue // For: query_param
  | boolean        // For: is_bot, is_vpn, is_datacenter
  | DeviceType;    // For: device

// ===== ACTION SETTINGS =====

export interface RedirectSettings {
  url: string; // Can use {{longUrl}} and {{shortUrl}} placeholders
}

export interface BlockAccessSettings {
  reason?: string;
}

export interface PasswordGateSettings {
  passwordHash: string;
  hint?: string;
}

export interface NotifySettings {
  notifyType?: 'webhook' | 'email';
  webhookUrl?: string;
  message?: string;
  sendEmail?: boolean;
  includeDatacenter?: boolean;
}

export type ActionSettings =
  | RedirectSettings
  | BlockAccessSettings
  | PasswordGateSettings
  | NotifySettings;

// ===== CORE ENTITIES =====

export interface RuleCondition {
  field: FieldType;
  operator: OperatorType;
  value: ConditionValue;
}

export interface LinkRule {
  id: number;
  name?: string | null;
  priority: number;
  enabled: boolean;
  match: MatchType;
  conditions: RuleCondition[];
  actionType: ActionType;
  actionSettings: ActionSettings;
  elseActionType?: ActionType | null;
  elseActionSettings?: ActionSettings | null;
  createdAt: string;
  updatedAt: string;
}

// ===== DTOs (Data Transfer Objects) =====

export interface CreateRuleDTO {
  name?: string;
  priority: number;
  enabled: boolean;
  match: MatchType;
  conditions: RuleCondition[];
  action: {
    type: ActionType;
    settings: ActionSettings;
  };
  elseAction?: {
    type: ActionType;
    settings: ActionSettings;
  };
}

export interface UpdateRuleDTO {
  name?: string | null;
  priority?: number;
  enabled?: boolean;
  match?: MatchType;
  conditions?: RuleCondition[];
  action?: {
    type: ActionType;
    settings: ActionSettings;
  };
  elseAction?: {
    type: ActionType;
    settings: ActionSettings;
  } | null;
}

// ===== API RESPONSES =====

export interface GetRulesResponse {
  success: boolean;
  data: LinkRule[];
}

export interface CreateRuleResponse {
  success: boolean;
  data: LinkRule;
}

export interface UpdateRuleResponse {
  success: boolean;
  data: LinkRule;
}

export interface DeleteRuleResponse {
  success: boolean;
  message: string;
}
