/**
 * Error Codes with Enhanced Metadata
 *
 * Each error includes:
 * - code: Unique identifier for programmatic handling
 * - message: Technical message for logging
 * - userMessage: User-friendly message to display
 * - statusCode: HTTP status code
 * - retryable: Whether the operation can be retried
 */

const ERRORS = {
  // ============================================================================
  // AUTHENTICATION ERRORS
  // ============================================================================
  UNAUTHORIZED: {
    code: "UNAUTHORIZED",
    message: "Unauthorized",
    userMessage: "You need to be logged in to access this resource",
    statusCode: 401,
    retryable: false,
  },
  INVALID_CREDENTIALS: {
    code: "INVALID_CREDENTIALS",
    message: "Invalid credentials",
    userMessage: "Invalid username or password",
    statusCode: 401,
    retryable: false,
  },
  USER_NOT_FOUND: {
    code: "USER_NOT_FOUND",
    message: "User not found",
    userMessage: "User not found",
    statusCode: 404,
    retryable: false,
  },
  // 400 (not 401) so clients do not mistake them for an expired session
  CURRENT_PASSWORD_REQUIRED: {
    code: "CURRENT_PASSWORD_REQUIRED",
    message: "Current password required",
    userMessage: "Enter your current password",
    statusCode: 400,
    retryable: false,
  },
  CURRENT_PASSWORD_INVALID: {
    code: "CURRENT_PASSWORD_INVALID",
    message: "Current password is incorrect",
    userMessage: "The current password is incorrect",
    statusCode: 400,
    retryable: false,
  },
  // 403: the session is fine, but this needs the Google or GitHub of the account
  ACCOUNT_CONFIRMATION_REQUIRED: {
    code: "ACCOUNT_CONFIRMATION_REQUIRED",
    message: "Confirm with the provider of your account",
    userMessage: "Confirm with Google or GitHub that it is you",
    statusCode: 403,
    retryable: false,
  },
  INVALID_RESET_TOKEN: {
    code: "INVALID_RESET_TOKEN",
    message: "Invalid or expired password reset token",
    userMessage: "This reset link is invalid or has expired. Request a new one.",
    statusCode: 400,
    retryable: false,
  },

  // ============================================================================
  // REGISTRATION/LOGIN ERRORS
  // ============================================================================
  USER_EXISTS: {
    code: "USER_EXISTS",
    message: "User already exists",
    userMessage: "A user with this username or email already exists",
    statusCode: 400,
    retryable: false,
  },
  EMAIL_EXISTS: {
    code: "EMAIL_EXISTS",
    message: "Email already exists",
    userMessage: "A user with this username or email already exists",
    statusCode: 400,
    retryable: false,
  },
  INVALID_DATA: {
    code: "INVALID_DATA",
    message: "Invalid data",
    userMessage: "The data provided is invalid",
    statusCode: 400,
    retryable: false,
  },

  // ============================================================================
  // GUEST SESSION ERRORS
  // ============================================================================
  GUEST_SESSION_EXISTS: {
    code: "GUEST_SESSION_EXISTS",
    message: "Guest session already exists",
    userMessage: "You already have an active guest session",
    statusCode: 400,
    retryable: false,
  },
  GUEST_SESSION_NOT_FOUND: {
    code: "GUEST_SESSION_NOT_FOUND",
    message: "Guest session not found",
    userMessage: "Your guest session has expired",
    statusCode: 404,
    retryable: false,
  },

  // ============================================================================
  // LINK ERRORS
  // ============================================================================
  LINK_NOT_FOUND: {
    code: "LINK_NOT_FOUND",
    message: "Link not found",
    userMessage: "The link you're looking for doesn't exist",
    statusCode: 404,
    retryable: false,
  },
  LINK_ACCESS_DENIED: {
    code: "LINK_ACCESS_DENIED",
    message: "Access denied",
    userMessage: "You don't have permission to access this link",
    statusCode: 403,
    retryable: false,
  },
  SHORT_URL_EXISTS: {
    code: "SHORT_URL_EXISTS",
    message: "Short URL already exists",
    userMessage: "This short URL is already taken",
    statusCode: 400,
    retryable: false,
  },
  UNSAFE_DESTINATION_URL: {
    code: "UNSAFE_DESTINATION_URL",
    message: "Destination URL is flagged as unsafe",
    userMessage:
      "This destination has been flagged as phishing or malware and can't be shortened",
    statusCode: 400,
    retryable: false,
  },
  DESTINATION_CHECK_LIMIT_EXCEEDED: {
    code: "DESTINATION_CHECK_LIMIT_EXCEEDED",
    message: "Too many new destinations today",
    userMessage: "You've used too many new destinations today. Try again tomorrow",
    statusCode: 429,
    retryable: true,
  },
  LINK_LIMIT_EXCEEDED: {
    code: "LINK_LIMIT_EXCEEDED",
    message: "Link limit exceeded",
    userMessage:
      "You've reached your link limit. Upgrade your plan to create more links",
    statusCode: 400,
    retryable: false,
  },
  LINK_NO_PASSWORD: {
    code: "LINK_NO_PASSWORD",
    message: "This link is not password protected",
    userMessage: "This link is not password protected",
    statusCode: 400,
    retryable: false,
  },
  LINK_DISABLED: {
    code: "LINK_DISABLED",
    message: "This link is disabled",
    userMessage: "This link has been disabled by the owner",
    statusCode: 403,
    retryable: false,
  },
  LINK_EXPIRED: {
    code: "LINK_EXPIRED",
    message: "This link has expired",
    userMessage: "This link has expired",
    statusCode: 410,
    retryable: false,
  },

  // ============================================================================
  // LINK RULES ERRORS
  // ============================================================================
  RULE_NOT_FOUND: {
    code: "RULE_NOT_FOUND",
    message: "Rule not found",
    userMessage: "The rule you're looking for doesn't exist",
    statusCode: 404,
    retryable: false,
  },
  RULE_LIMIT_EXCEEDED: {
    code: "RULE_LIMIT_EXCEEDED",
    message: "Rule limit exceeded",
    userMessage: "You've reached the maximum number of rules for this link",
    statusCode: 403,
    retryable: false,
  },
  RULES_TOO_LARGE: {
    code: "RULES_TOO_LARGE",
    message: "The rules of this link take up too much. Shorten or delete some",
    userMessage: "The rules of this link take up too much. Shorten or delete some",
    statusCode: 400,
    retryable: false,
  },
  CONDITION_LIMIT_EXCEEDED: {
    code: "CONDITION_LIMIT_EXCEEDED",
    message: "Condition limit exceeded",
    userMessage:
      "You've reached the maximum number of conditions for this rule",
    statusCode: 403,
    retryable: false,
  },

  // ============================================================================
  // GROUP ERRORS
  // ============================================================================
  GROUP_NOT_FOUND: {
    code: "GROUP_NOT_FOUND",
    message: "Group not found",
    userMessage: "The group you're looking for doesn't exist",
    statusCode: 404,
    retryable: false,
  },
  GROUP_ACCESS_DENIED: {
    code: "GROUP_ACCESS_DENIED",
    message: "Access denied to group",
    userMessage: "You don't have permission to access this group",
    statusCode: 403,
    retryable: false,
  },
  GROUP_NAME_EXISTS: {
    code: "GROUP_NAME_EXISTS",
    message: "Group name already exists",
    userMessage: "You already have a group with this name",
    statusCode: 400,
    retryable: false,
  },
  GROUP_LIMIT_EXCEEDED: {
    code: "GROUP_LIMIT_EXCEEDED",
    message: "Group limit exceeded",
    userMessage: "You've reached your group limit. Upgrade your plan to create more groups",
    statusCode: 400,
    retryable: false,
  },
  GROUPS_NOT_AVAILABLE: {
    code: "GROUPS_NOT_AVAILABLE",
    message: "Groups not available on this plan",
    userMessage: "Groups are not available on your current plan. Upgrade to use this feature",
    statusCode: 403,
    retryable: false,
  },

  // ============================================================================
  // TAG ERRORS
  // ============================================================================
  TAG_NOT_FOUND: {
    code: "TAG_NOT_FOUND",
    message: "Tag not found",
    userMessage: "The tag you're looking for doesn't exist",
    statusCode: 404,
    retryable: false,
  },
  TAG_ACCESS_DENIED: {
    code: "TAG_ACCESS_DENIED",
    message: "Access denied to tag",
    userMessage: "You don't have permission to access this tag",
    statusCode: 403,
    retryable: false,
  },
  TAG_NAME_EXISTS: {
    code: "TAG_NAME_EXISTS",
    message: "Tag name already exists",
    userMessage: "You already have a tag with this name",
    statusCode: 400,
    retryable: false,
  },
  TAG_LIMIT_EXCEEDED: {
    code: "TAG_LIMIT_EXCEEDED",
    message: "Tag limit exceeded",
    userMessage: "You've reached your tag limit. Upgrade your plan to create more tags",
    statusCode: 400,
    retryable: false,
  },
  TAGS_PER_LINK_EXCEEDED: {
    code: "TAGS_PER_LINK_EXCEEDED",
    message: "Tags per link limit exceeded",
    userMessage: "You've reached the maximum number of tags for this link",
    statusCode: 400,
    retryable: false,
  },
  TAGS_NOT_AVAILABLE: {
    code: "TAGS_NOT_AVAILABLE",
    message: "Tags not available on this plan",
    userMessage: "Tags are not available on your current plan. Upgrade to use this feature",
    statusCode: 403,
    retryable: false,
  },

  // ============================================================================
  // RATE LIMITING ERRORS
  // ============================================================================
  RATE_LIMIT_EXCEEDED: {
    code: "RATE_LIMIT_EXCEEDED",
    message: "Too many requests",
    userMessage: "Too many requests. Please try again later",
    statusCode: 429,
    retryable: true,
  },
  LOGIN_LIMIT_EXCEEDED: {
    code: "LOGIN_LIMIT_EXCEEDED",
    message: "Too many failed sign-ins from this connection. Try again in 15 minutes",
    userMessage:
      "Too many failed sign-ins from this connection, maybe by someone else who shares it. Try again in 15 minutes",
    statusCode: 429,
    retryable: true,
  },
  TRY_AGAIN_SOON: {
    code: "TRY_AGAIN_SOON",
    message: "Many people are entering at once. Try again in a moment",
    userMessage: "Many people are entering at once. Try again in a moment",
    statusCode: 429,
    retryable: true,
  },
  PASSWORD_VERIFY_LIMIT_EXCEEDED: {
    code: "PASSWORD_VERIFY_LIMIT_EXCEEDED",
    message: "Too many password attempts for this link. Please try again later.",
    userMessage: "Too many password attempts for this link. Please try again later.",
    statusCode: 429,
    retryable: true,
  },

  // ============================================================================
  // FILE UPLOAD ERRORS
  // ============================================================================
  FILE_REQUIRED: {
    code: 'FILE_REQUIRED',
    message: 'No file uploaded',
    userMessage: 'Please select a file to upload',
    statusCode: 400,
    retryable: false,
  },
  INVALID_FILE_TYPE: {
    code: 'INVALID_FILE_TYPE',
    message: 'Invalid file type',
    userMessage: 'Only PNG, JPG, GIF, and WEBP files are allowed',
    statusCode: 400,
    retryable: false,
  },
  FILE_TOO_LARGE: {
    code: 'FILE_TOO_LARGE',
    message: 'File exceeds size limit',
    userMessage: 'File size must be less than 2MB',
    statusCode: 400,
    retryable: false,
  },
  IMAGE_TOO_SMALL: {
    code: 'IMAGE_TOO_SMALL',
    message: 'Image dimensions too small',
    userMessage: 'Image must be at least 150x150 pixels',
    statusCode: 400,
    retryable: false,
  },
  IMAGE_TOO_LARGE: {
    code: 'IMAGE_TOO_LARGE',
    message: 'Image dimensions too large',
    userMessage: 'Image dimensions must not exceed 2000x2000 pixels',
    statusCode: 400,
    retryable: false,
  },
  UPLOAD_HOUR_LIMIT_EXCEEDED: {
    code: 'UPLOAD_HOUR_LIMIT_EXCEEDED',
    message: 'You have uploaded too many images in the last hour. Try again later',
    userMessage: 'You have uploaded too many images in the last hour. Try again later',
    statusCode: 429,
    retryable: true,
  },
  UPLOAD_DAY_LIMIT_EXCEEDED: {
    code: 'UPLOAD_DAY_LIMIT_EXCEEDED',
    message: 'You have reached the limit of 100 images a day. Try again tomorrow',
    userMessage: 'You have reached the limit of 100 images a day. Try again tomorrow',
    statusCode: 429,
    retryable: true,
  },
  UPLOAD_FAILED: {
    code: 'UPLOAD_FAILED',
    message: 'Upload failed',
    userMessage: 'Failed to upload file. Please try again',
    statusCode: 500,
    retryable: true,
  },

  // ============================================================================
  // CUSTOM DOMAIN ERRORS
  // ============================================================================
  DOMAIN_NOT_FOUND: {
    code: "DOMAIN_NOT_FOUND",
    message: "Domain not found",
    userMessage: "The domain you're looking for doesn't exist",
    statusCode: 404,
    retryable: false,
  },
  DOMAIN_ACCESS_DENIED: {
    code: "DOMAIN_ACCESS_DENIED",
    message: "Access denied to domain",
    userMessage: "You don't have permission to access this domain",
    statusCode: 403,
    retryable: false,
  },
  DOMAIN_ALREADY_EXISTS: {
    code: "DOMAIN_ALREADY_EXISTS",
    message: "Domain already registered",
    userMessage: "This domain is already registered in Linkkk",
    statusCode: 400,
    retryable: false,
  },
  DOMAIN_INVALID: {
    code: "DOMAIN_INVALID",
    message: "Invalid domain format",
    userMessage: "The domain format is invalid",
    statusCode: 400,
    retryable: false,
  },
  DOMAIN_DNS_FAILED: {
    code: "DOMAIN_DNS_FAILED",
    message: "DNS verification failed",
    userMessage: "DNS verification failed. Make sure your CNAME record is pointing to linkkk.dev and try again",
    statusCode: 400,
    retryable: true,
  },
  DOMAIN_LIMIT_EXCEEDED: {
    code: "DOMAIN_LIMIT_EXCEEDED",
    message: "Domain limit exceeded",
    userMessage: "You've reached your custom domain limit. Upgrade your plan to add more domains",
    statusCode: 400,
    retryable: false,
  },

  // ============================================================================
  // SYSTEM ERRORS
  // ============================================================================
  INTERNAL_ERROR: {
    code: "INTERNAL_ERROR",
    message: "Internal server error",
    userMessage: "Something went wrong on our end. Please try again later",
    statusCode: 500,
    retryable: true,
  },
  DATABASE_ERROR: {
    code: "DATABASE_ERROR",
    message: "Database error",
    userMessage: "Database connection error. Please try again later",
    statusCode: 500,
    retryable: true,
  },
};

/**
 * Helper function to check if an error is retryable
 */
ERRORS.isRetryable = (code) => {
  const error = Object.values(ERRORS).find((err) => err.code === code);
  return error?.retryable || false;
};

/**
 * Error categories for analytics and filtering
 */
ERRORS.categories = {
  AUTH: [
    "UNAUTHORIZED",
    "INVALID_CREDENTIALS",
    "USER_NOT_FOUND",
    "CURRENT_PASSWORD_REQUIRED",
    "CURRENT_PASSWORD_INVALID",
    "ACCOUNT_CONFIRMATION_REQUIRED",
    "INVALID_RESET_TOKEN",
  ],
  USER: ["USER_EXISTS", "INVALID_DATA"],
  GUEST: ["GUEST_SESSION_EXISTS", "GUEST_SESSION_NOT_FOUND"],
  LINK: [
    "LINK_NOT_FOUND",
    "LINK_ACCESS_DENIED",
    "SHORT_URL_EXISTS",
    "LINK_LIMIT_EXCEEDED",
    "UNSAFE_DESTINATION_URL",
    "DESTINATION_CHECK_LIMIT_EXCEEDED",
    "LINK_NO_PASSWORD",
    "LINK_DISABLED",
    "LINK_EXPIRED",
  ],
  GROUP: [
    "GROUP_NOT_FOUND",
    "GROUP_ACCESS_DENIED",
    "GROUP_NAME_EXISTS",
    "GROUP_LIMIT_EXCEEDED",
    "GROUPS_NOT_AVAILABLE",
  ],
  TAG: [
    "TAG_NOT_FOUND",
    "TAG_ACCESS_DENIED",
    "TAG_NAME_EXISTS",
    "TAG_LIMIT_EXCEEDED",
    "TAGS_PER_LINK_EXCEEDED",
    "TAGS_NOT_AVAILABLE",
  ],
  RATE_LIMIT: ["RATE_LIMIT_EXCEEDED", "LOGIN_LIMIT_EXCEEDED", "PASSWORD_VERIFY_LIMIT_EXCEEDED", "TRY_AGAIN_SOON"],
  SYSTEM: ["INTERNAL_ERROR", "DATABASE_ERROR"],
};

module.exports = ERRORS;
