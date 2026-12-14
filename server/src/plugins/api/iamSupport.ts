import type { FastifyRequest } from "fastify";

import {
  createProblem,
  type ProblemDetails,
} from "../../app/problemDetails";
import type {
  AuditEventWriteRouteHandler,
  IamInvitationCreateHandlerInput,
  IamInvitationCreateHandlerResult,
  IamInvitationCreateRouteHandler,
  IamInvitationRevokeRouteHandler,
  IamInvitationStatusFilter,
  IamRoleBindingCreateRouteHandler,
  IamRoleBindingDeleteRouteHandler,
  IamRoleBindingUpdateRouteHandler,
  IamUserProvisionRouteHandler,
  IamUserTokenRotateRouteHandler,
} from "../../app/types";
import { MAX_API_TOKEN_EXPIRATION_DAYS } from "./routeConstants";
import {
  createAccountDisabledProblem,
  createSessionRevokedProblem,
  createTeamNotFoundProblem,
  MAX_IAM_INVITATION_EXPIRES_IN_DAYS,
  type PreparedJsonResponse,
  writeAuditEventIfConfigured,
} from "./routeSupport";
import {
  isJsonObject,
  parseRequiredTrimmedString,
  requiredStringReason,
  singleFieldValidationProblem,
} from "./routeValidation";
import type {
  IamInvitationListQuery,
  IamRoleBindingListQuery,
} from "./routeTypes";
import {
  toApiTokenWire,
  toInvitationWire,
  toRoleBindingWire,
} from "./wireSerializers";

export function parseIamRoleBindingListInput(query: IamRoleBindingListQuery):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        teamId: string;
      };
    } {
  const teamId = parseRequiredTrimmedString(query.team_id);

  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(query.team_id),
      ),
    };
  }

  return {
    kind: "success",
    value: {
      teamId,
    },
  };
}

export function parseIamRoleBindingUpdateInput(body: unknown):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        roleId: string;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "role binding update body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const roleId = parseRequiredTrimmedString(body.role_id);
  if (roleId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "role_id must be a non-empty string",
        "role_id",
        requiredStringReason(body.role_id),
      ),
    };
  }

  return {
    kind: "success",
    value: {
      roleId,
    },
  };
}

export function parseIamRoleBindingCreateInput(
  body: unknown,
  createdBy: string,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        appId: string | null;
        createdBy: string;
        roleId: string;
        teamId: string;
        userSelector:
          | {
              type: "userId";
              userId: string;
            }
          | {
              type: "email";
              email: string;
            };
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "role binding creation body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const teamId = parseRequiredTrimmedString(body.team_id);
  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(body.team_id),
      ),
    };
  }

  const roleId = parseRequiredTrimmedString(body.role_id);
  if (roleId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "role_id must be a non-empty string",
        "role_id",
        requiredStringReason(body.role_id),
      ),
    };
  }

  const userId = parseOptionalTrimmedString(body.user_id);
  const email = parseOptionalTrimmedString(body.email);
  if (userId.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "user_id must be a non-empty string when provided",
        "user_id",
        typeof body.user_id === "string" ? "required" : "invalid_type",
      ),
    };
  }

  if (email.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "email must be a non-empty string when provided",
        "email",
        typeof body.email === "string" ? "required" : "invalid_type",
      ),
    };
  }

  if ((userId.value === null && email.value === null) || (userId.value && email.value)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "exactly one of user_id or email is required",
        "user_selector",
        "invalid_combination",
      ),
    };
  }

  const appId = parseIamAppId(body);
  if (appId.kind === "error") {
    return appId;
  }

  return {
    kind: "success",
    value: {
      appId: appId.value,
      createdBy,
      roleId,
      teamId,
      userSelector:
        userId.value !== null
          ? {
              type: "userId",
              userId: userId.value,
            }
          : {
              email: email.value!,
              type: "email",
            },
    },
  };
}

export function parseIamInvitationListInput(query: IamInvitationListQuery):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        status: IamInvitationStatusFilter;
        teamId: string;
      };
    } {
  const teamId = parseRequiredTrimmedString(query.team_id);

  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(query.team_id),
      ),
    };
  }

  const status = parseOptionalTrimmedString(query.status);
  if (status.kind === "error" || !isIamInvitationStatusFilter(status.value)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "status must be one of: pending, accepted, revoked, expired, all",
        "status",
        status.kind === "error" ? "invalid_type" : "invalid_value",
      ),
    };
  }

  return {
    kind: "success",
    value: {
      status: status.value ?? "pending",
      teamId,
    },
  };
}

export function parseIamInvitationCreateInput(
  body: unknown,
  createdBy: string,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        appId: string | null;
        createdBy: string;
        expiresInDays: number | null;
        roleId: string;
        target:
          | {
              type: "email";
              email: string;
            }
          | {
              type: "github_handle";
              githubHandle: string;
            };
        teamId: string;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "invitation creation body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const teamId = parseRequiredTrimmedString(body.team_id);
  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(body.team_id),
      ),
    };
  }

  // Exactly one of email | github_handle, mirroring the role-binding selector.
  const target = parseIamInvitationTarget(body, "", "invitation_target");
  if (target.kind === "error") {
    return target;
  }

  const roleId = parseRequiredTrimmedString(body.role_id);
  if (roleId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "role_id must be a non-empty string",
        "role_id",
        requiredStringReason(body.role_id),
      ),
    };
  }

  const expiresInDays = parseOptionalPositiveInteger(
    body.expires_in_days,
    "expires_in_days",
    MAX_IAM_INVITATION_EXPIRES_IN_DAYS,
  );
  if (expiresInDays.kind === "error") {
    return {
      kind: "error",
      problem: expiresInDays.problem,
    };
  }

  const appId = parseIamAppId(body);
  if (appId.kind === "error") {
    return appId;
  }

  return {
    kind: "success",
    value: {
      appId: appId.value,
      createdBy,
      expiresInDays: expiresInDays.value,
      roleId,
      target: target.value,
      teamId,
    },
  };
}

/**
 * Reads exactly one of `email` / `github_handle` from `body`. `fieldPrefix`
 * names the fields in validation problems (for a nested object, e.g.
 * "owner."); `combinationField` names the "exactly one" problem.
 */
export function parseIamInvitationTarget(
  body: Record<string, unknown>,
  fieldPrefix: string,
  combinationField: string,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: IamInvitationCreateHandlerInput["target"];
    } {
  const emailField = `${fieldPrefix}email`;
  const githubHandleField = `${fieldPrefix}github_handle`;
  const email = parseOptionalTrimmedString(body.email);
  const githubHandle = parseOptionalTrimmedString(body.github_handle);
  if (email.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${emailField} must be a non-empty string when provided`,
        emailField,
        typeof body.email === "string" ? "required" : "invalid_type",
      ),
    };
  }

  if (githubHandle.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${githubHandleField} must be a non-empty string when provided`,
        githubHandleField,
        typeof body.github_handle === "string" ? "required" : "invalid_type",
      ),
    };
  }

  if (email.value !== null && githubHandle.value === null) {
    return {
      kind: "success",
      value: { email: email.value, type: "email" },
    };
  }

  if (email.value === null && githubHandle.value !== null) {
    return {
      kind: "success",
      value: { githubHandle: githubHandle.value, type: "github_handle" },
    };
  }

  return {
    kind: "error",
    problem: singleFieldValidationProblem(
      `exactly one of ${emailField} or ${githubHandleField} is required`,
      combinationField,
      "invalid_combination",
    ),
  };
}

export function parseIamUserProvisionInput(
  body: unknown,
  createdBy: string,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        appId: string | null;
        createdBy: string;
        displayName: string | null;
        email: string;
        expiresInDays?: number;
        roleId: string;
        teamId: string;
        tokenDisplayName: string;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "user provision body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const teamId = parseRequiredTrimmedString(body.team_id);
  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(body.team_id),
      ),
    };
  }

  const email = parseRequiredTrimmedString(body.email);
  if (email === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "email must be a non-empty string",
        "email",
        requiredStringReason(body.email),
      ),
    };
  }

  const roleId = parseRequiredTrimmedString(body.role_id);
  if (roleId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "role_id must be a non-empty string",
        "role_id",
        requiredStringReason(body.role_id),
      ),
    };
  }

  const displayName = parseOptionalTrimmedString(body.display_name);
  if (displayName.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "display_name must be a non-empty string when provided",
        "display_name",
        "invalid_type",
      ),
    };
  }

  const tokenDisplayName = parseOptionalTrimmedString(body.token_display_name);
  if (tokenDisplayName.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "token_display_name must be a non-empty string when provided",
        "token_display_name",
        "invalid_type",
      ),
    };
  }

  const expiresInDays = parseOptionalPositiveInteger(
    body.expires_in_days,
    "expires_in_days",
    MAX_API_TOKEN_EXPIRATION_DAYS,
  );
  if (expiresInDays.kind === "error") {
    return {
      kind: "error",
      problem: expiresInDays.problem,
    };
  }

  const appId = parseIamAppId(body);
  if (appId.kind === "error") {
    return appId;
  }

  return {
    kind: "success",
    value: {
      appId: appId.value,
      createdBy,
      displayName: displayName.value,
      email,
      ...(expiresInDays.value !== null
        ? { expiresInDays: expiresInDays.value }
        : {}),
      roleId,
      teamId,
      tokenDisplayName: tokenDisplayName.value ?? `${email} (provisioned)`,
    },
  };
}

export function prepareIamUserProvisionResponse(
  result: Awaited<ReturnType<IamUserProvisionRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "provisioned") {
    return {
      body: {
        api_token: toApiTokenWire(result.apiToken),
        role_binding: toRoleBindingWire(result.roleBinding),
        token: result.plaintextToken,
        user: result.user,
      },
      status: 201,
    };
  }

  if (result.outcome === "user_exists") {
    const problem = createProblem({
      detail:
        "an account already exists for this email; grant a role to an existing user with POST /v1/iam/role-bindings instead",
      status: 409,
      typeSuffix: "user-exists",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "account_disabled") {
    const problem = createAccountDisabledProblem(result.reason);
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "session_revoked") {
    const problem = createSessionRevokedProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "app_scope_role_not_supported") {
    const problem = createAppScopeRoleNotSupportedProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "not_found" && result.reason === "app_not_found") {
    const problem = createGrantAppNotFoundProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "role_not_supported") {
    const problem = createProblem({
      detail: "role is not supported for user provisioning",
      status: 400,
      typeSuffix: "role-not-supported",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem =
    result.reason === "team_not_found"
      ? createTeamNotFoundProblem({
          outcome: "not_found",
          reason: "team_not_found",
        })
      : createProblem({
          detail: "role was not found",
          extensions: {
            outcome: result.outcome,
            reason: result.reason,
          },
          status: 404,
          typeSuffix: "not-found",
        });

  return {
    body: problem,
    status: problem.status,
  };
}

export function parseIamUserTokenRotateInput(body: unknown):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        expiresInDays?: number;
        teamId: string;
        tokenDisplayName: string | null;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "token rotation body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const teamId = parseRequiredTrimmedString(body.team_id);
  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(body.team_id),
      ),
    };
  }

  const tokenDisplayName = parseOptionalTrimmedString(body.token_display_name);
  if (tokenDisplayName.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "token_display_name must be a non-empty string when provided",
        "token_display_name",
        "invalid_type",
      ),
    };
  }

  const expiresInDays = parseOptionalPositiveInteger(
    body.expires_in_days,
    "expires_in_days",
    MAX_API_TOKEN_EXPIRATION_DAYS,
  );
  if (expiresInDays.kind === "error") {
    return {
      kind: "error",
      problem: expiresInDays.problem,
    };
  }

  return {
    kind: "success",
    value: {
      ...(expiresInDays.value !== null
        ? { expiresInDays: expiresInDays.value }
        : {}),
      teamId,
      tokenDisplayName: tokenDisplayName.value,
    },
  };
}

export function prepareIamUserTokenRotateResponse(
  result: Awaited<ReturnType<IamUserTokenRotateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "rotated") {
    return {
      body: {
        api_token: toApiTokenWire(result.apiToken),
        revoked_api_token_count: result.revokedApiTokenCount,
        token: result.plaintextToken,
        user: {
          email: result.user.email,
          id: result.user.id,
          owner_team_id: result.user.ownerTeamId,
        },
      },
      status: 201,
    };
  }

  const problem = iamUserTokenRotateProblem(result);
  return {
    body: problem,
    status: problem.status,
  };
}

function iamUserTokenRotateProblem(
  result: Exclude<
    Awaited<ReturnType<IamUserTokenRotateRouteHandler>>,
    { outcome: "rotated" }
  >,
): ProblemDetails {
  switch (result.outcome) {
    case "not_found":
      // One answer for everything that is not a service account this team
      // owns, so the route does not confirm what else exists.
      return createProblem({
        detail: "no service account owned by this team has that id",
        extensions: {
          outcome: result.outcome,
          reason: result.reason,
        },
        status: 404,
        typeSuffix: "not-found",
      });
    case "account_disabled":
      return createAccountDisabledProblem(result.reason);
    case "session_revoked":
      return createSessionRevokedProblem();
  }
}

function createServiceAccountOtherTeamProblem(): ProblemDetails {
  return createProblem({
    detail:
      "this account is a service account owned by another team and cannot be added to this one",
    extensions: {
      reason: "service_account_other_team",
    },
    status: 409,
    typeSuffix: "service-account-conflict",
  });
}

export function prepareIamRoleBindingCreateResponse(
  result: Awaited<ReturnType<IamRoleBindingCreateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "created" || result.outcome === "already_exists") {
    return {
      body: {
        // Whether this call inserted the binding; false when the member
        // already held this role.
        created: result.outcome === "created",
        role_binding: toRoleBindingWire(result.roleBinding),
      },
      status: result.outcome === "created" ? 201 : 200,
    };
  }

  if (result.outcome === "account_disabled") {
    const problem = createAccountDisabledProblem(result.reason);
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "service_account_other_team") {
    const problem = createServiceAccountOtherTeamProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "app_scope_role_not_supported") {
    const problem = createAppScopeRoleNotSupportedProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "not_found" && result.reason === "app_not_found") {
    const problem = createGrantAppNotFoundProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "role_not_supported") {
    const problem = createProblem({
      detail: "role is not supported for team role binding grants",
      status: 400,
      typeSuffix: "role-not-supported",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "not_found") {
    const problem =
      result.reason === "team_not_found"
        ? createTeamNotFoundProblem({
            outcome: "not_found",
            reason: "team_not_found",
          })
        : createProblem({
            detail:
              result.reason === "user_not_found"
                ? "user was not found"
                : "role was not found",
            extensions: {
              outcome: result.outcome,
              reason: result.reason,
            },
            status: 404,
            typeSuffix: "not-found",
          });

    return {
      body: problem,
      status: problem.status,
    };
  }

  throw new Error(`unhandled IAM role binding create outcome: ${result}`);
}

export function prepareIamRoleBindingDeleteResponse(
  result: Awaited<ReturnType<IamRoleBindingDeleteRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "deleted") {
    return {
      body: {},
      status: 204,
    };
  }

  if (result.outcome === "last_owner") {
    const problem = createProblem({
      detail: "cannot remove the last owner role binding for the team",
      status: 409,
      typeSuffix: "last-owner",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createRoleBindingNotFoundProblem();
  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareIamRoleBindingUpdateResponse(
  result: Awaited<ReturnType<IamRoleBindingUpdateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "updated" || result.outcome === "unchanged") {
    return {
      body: {
        role_binding: toRoleBindingWire(result.roleBinding),
      },
      status: 200,
    };
  }

  if (result.outcome === "last_owner") {
    const problem = createProblem({
      detail: "cannot change the role of the last owner role binding for the team",
      status: 409,
      typeSuffix: "last-owner",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "role_binding_exists") {
    const problem = createProblem({
      detail: "the member already holds the requested role in this team",
      extensions: {
        outcome: result.outcome,
        role_binding: toRoleBindingWire(result.roleBinding),
      },
      status: 409,
      typeSuffix: "role-binding-exists",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "app_scope_role_not_supported") {
    const problem = createAppScopeRoleNotSupportedProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "role_not_supported") {
    const problem = createProblem({
      detail: "role is not supported for team role binding updates",
      status: 400,
      typeSuffix: "role-not-supported",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "not_found" && result.reason === "role_not_found") {
    const problem = createProblem({
      detail: "role was not found",
      extensions: {
        outcome: result.outcome,
        reason: result.reason,
      },
      status: 404,
      typeSuffix: "not-found",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createRoleBindingNotFoundProblem();
  return {
    body: problem,
    status: problem.status,
  };
}

// An invitation either waits for the account to sign in (invitation.created)
// or, when the account exists, grants the role at once: that grant is audited
// as the role binding it is, so the audit log names who received access.
export async function writeIamInvitationAuditEvents(
  handler: AuditEventWriteRouteHandler | undefined,
  request: FastifyRequest,
  result: IamInvitationCreateHandlerResult,
): Promise<void> {
  if (result.outcome === "pending" && result.created) {
    await writeAuditEventIfConfigured(handler, request, {
      action: "iam.invitation.created",
      afterState: result.invitation as unknown as Record<string, unknown>,
      beforeState: null,
      resourceId: result.invitation.id,
      resourceType: "team_invitation",
      result: "success",
      teamId: result.invitation.teamId,
    });
    return;
  }

  if (result.outcome === "accepted_existing_user" && result.roleBindingCreated) {
    await writeAuditEventIfConfigured(handler, request, {
      action: "iam.role_binding.created",
      afterState: {
        ...result.roleBinding,
        membershipCreated: result.membershipCreated,
      } as unknown as Record<string, unknown>,
      beforeState: null,
      resourceId: result.roleBinding.id,
      resourceType: "role_binding",
      result: "success",
      teamId: result.roleBinding.teamId,
    });
  }
}

export function prepareIamInvitationCreateResponse(
  result: Awaited<ReturnType<IamInvitationCreateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "pending") {
    return {
      body: {
        // `created` on an invitation response: this call created something,
        // an invitation (pending) or a role binding (accepted_existing_user).
        created: result.created,
        invitation: toInvitationWire(result.invitation),
        outcome: "pending",
      },
      status: result.created ? 201 : 200,
    };
  }

  if (
    result.outcome === "accepted_existing_user" ||
    result.outcome === "already_granted"
  ) {
    return {
      body: {
        // A concurrent request can win the binding's insert, so an
        // accepted_existing_user answer may have created nothing.
        created:
          result.outcome === "accepted_existing_user" &&
          result.roleBindingCreated,
        invitation: result.invitation ? toInvitationWire(result.invitation) : null,
        outcome: result.outcome,
        role_binding: toRoleBindingWire(result.roleBinding),
      },
      status: 200,
    };
  }

  if (result.outcome === "conflict") {
    const problem = createProblem({
      detail: "a pending invitation already exists for this team and email",
      extensions: {
        outcome: result.outcome,
        reason: result.reason,
      },
      status: 409,
      typeSuffix: "invitation-conflict",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "account_disabled") {
    const problem = createAccountDisabledProblem(result.reason);
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "service_account_other_team") {
    const problem = createServiceAccountOtherTeamProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "app_scope_role_not_supported") {
    const problem = createAppScopeRoleNotSupportedProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "not_found" && result.reason === "app_not_found") {
    const problem = createGrantAppNotFoundProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "role_not_supported") {
    const problem = createProblem({
      detail: "role is not supported for invitations",
      status: 400,
      typeSuffix: "role-not-supported",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "handle_not_found") {
    const problem = createProblem({
      detail: "no GitHub account was found for that handle",
      extensions: {
        outcome: result.outcome,
      },
      status: 422,
      typeSuffix: "github-handle-not-found",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "handle_lookup_failed") {
    const problem = createProblem({
      detail:
        "GitHub handle lookup is unavailable; try again or invite by email",
      extensions: {
        outcome: result.outcome,
      },
      status: 503,
      typeSuffix: "github-handle-lookup-failed",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem =
    result.reason === "team_not_found"
      ? createTeamNotFoundProblem({
          outcome: "not_found",
          reason: "team_not_found",
        })
      : createProblem({
          detail: "role was not found",
          extensions: {
            outcome: result.outcome,
            reason: result.reason,
          },
          status: 404,
          typeSuffix: "not-found",
        });

  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareIamInvitationRevokeResponse(
  result: Awaited<ReturnType<IamInvitationRevokeRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "revoked") {
    return {
      body: {},
      status: 204,
    };
  }

  if (result.outcome === "conflict") {
    const problem = createProblem({
      detail: "invitation is not pending",
      extensions: {
        outcome: result.outcome,
        reason: result.reason,
      },
      status: 409,
      typeSuffix: "invitation-not-pending",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createInvitationNotFoundProblem();
  return {
    body: problem,
    status: problem.status,
  };
}

export function createRoleBindingNotFoundProblem(): ProblemDetails {
  return createProblem({
    detail: "role binding was not found",
    extensions: {
      outcome: "not_found",
      reason: "role_binding_not_found",
    },
    status: 404,
    typeSuffix: "not-found",
  });
}

export function createInvitationNotFoundProblem(): ProblemDetails {
  return createProblem({
    detail: "invitation was not found",
    extensions: {
      outcome: "not_found",
      reason: "invitation_not_found",
    },
    status: 404,
    typeSuffix: "not-found",
  });
}

function isIamInvitationStatusFilter(
  value: string | null,
): value is IamInvitationStatusFilter | null {
  return (
    value === null ||
    value === "pending" ||
    value === "accepted" ||
    value === "revoked" ||
    value === "expired" ||
    value === "all"
  );
}

function parseOptionalPositiveInteger(
  value: unknown,
  field: string,
  max: number,
):
  | {
      kind: "success";
      value: number | null;
    }
  | {
      kind: "error";
      problem: ProblemDetails;
    } {
  if (value === undefined || value === null) {
    return {
      kind: "success",
      value: null,
    };
  }

  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > max
  ) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be a positive integer no greater than ${max}`,
        field,
        typeof value === "number" ? "out_of_range" : "invalid_type",
      ),
    };
  }

  return {
    kind: "success",
    value,
  };
}

/**
 * The optional `app_id` of a grant: the one app of `team_id` the role is
 * granted on. Absent or null grants the role on the whole team.
 */
function parseIamAppId(body: Record<string, unknown>):
  | { kind: "error"; problem: ProblemDetails }
  | { kind: "success"; value: string | null } {
  const appId = parseOptionalTrimmedString(body.app_id);
  if (appId.kind === "error") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "app_id must be a non-empty string when provided",
        "app_id",
        typeof body.app_id === "string" ? "required" : "invalid_type",
      ),
    };
  }

  return appId;
}

/** `400 role-not-supported` for a team-level role granted on one app. */
function createAppScopeRoleNotSupportedProblem(): ProblemDetails {
  return createProblem({
    detail:
      "only the viewer and developer roles can be granted on one app; grant other roles on the team",
    extensions: {
      reason: "app_scope_role",
    },
    status: 400,
    typeSuffix: "role-not-supported",
  });
}

/** `404 not-found` for an `app_id` that is not one of the team's apps. */
function createGrantAppNotFoundProblem(): ProblemDetails {
  return createProblem({
    detail: "app was not found in this team",
    extensions: {
      outcome: "not_found",
      reason: "app_not_found",
    },
    status: 404,
    typeSuffix: "not-found",
  });
}

function parseOptionalTrimmedString(value: unknown):
  | {
      kind: "success";
      value: string | null;
    }
  | {
      kind: "error";
    } {
  if (value === undefined || value === null) {
    return {
      kind: "success",
      value: null,
    };
  }

  if (typeof value !== "string") {
    return {
      kind: "error",
    };
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return {
      kind: "error",
    };
  }

  return {
    kind: "success",
    value: trimmed,
  };
}
