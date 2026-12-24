import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import type { TeamInvitationStatus } from "../../model/iam";
import { authenticatedRequest } from "../client";
import type {
  IamInvitationCreateBody,
  IamRoleBindingCreateBody,
  IamRoleBindingUpdateBody,
  IamUserProvisionBody,
  IamUserTokenRotateBody,
} from "../types";
import {
  fromIamUserProvisionWireResponse,
  fromIamUserTokenRotateWireResponse,
  fromInvitationCreateWireResponse,
  fromInvitationWire,
  fromRoleBindingCreateWireResponse,
  fromRoleBindingWire,
  fromRoleWire,
  toIamInvitationWireBody,
  toIamRoleBindingUpdateWireBody,
  toIamRoleBindingWireBody,
  toIamUserProvisionWireBody,
  toIamUserTokenRotateWireBody,
  type IamUserProvisionWireResponse,
  type IamUserTokenRotateWireResponse,
  type InvitationCreateWireResponse,
  type InvitationsListWireResponse,
  type RoleBindingCreateWireResponse,
  type RoleBindingsListWireResponse,
  type RolesListWireResponse,
} from "../wire";
import { teamKeys, type TeamAccessRead } from "./teams";
import { isSessionEnded } from "./tokens";

/** `status` filter accepted by `GET /v1/iam/invitations`. */
export type InvitationStatusFilter = TeamInvitationStatus | "all";

export const iamKeys = {
  all: ["iam"] as const,
  roles: () => [...iamKeys.all, "roles"] as const,
  roleBindingList: (teamId: string) =>
    [...iamKeys.all, "role-bindings", teamId] as const,
  /** Prefix covering every status tab of one team — mutation invalidation target. */
  invitationLists: (teamId: string) =>
    [...iamKeys.all, "invitations", teamId] as const,
  invitationList: (teamId: string, status: InvitationStatusFilter) =>
    [...iamKeys.invitationLists(teamId), status] as const,
};

/** Refresh the caller's permissions first in case they removed or demoted themselves. */
async function invalidateTeamMembership(
  queryClient: QueryClient,
  teamId: string,
): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: teamKeys.access(teamId) });
  await queryClient.invalidateQueries({
    queryKey: iamKeys.roleBindingList(teamId),
    refetchType: "none",
  });

  const read = queryClient.getQueryData<TeamAccessRead>(teamKeys.access(teamId));
  if (read?.kind === "granted" && read.access.permissions.includes("iam.manage")) {
    await queryClient.refetchQueries({
      queryKey: iamKeys.roleBindingList(teamId),
      type: "active",
    });
  }
}

export function useRoles() {
  return useQuery({
    queryKey: iamKeys.roles(),
    queryFn: async ({ signal }) => {
      const { roles } = await authenticatedRequest<RolesListWireResponse>({
        method: "GET",
        path: "/iam/roles",
        signal,
      });
      return roles.map(fromRoleWire);
    },
  });
}

/** Skip the request until the server confirms iam.manage. */
export function useRoleBindings(
  teamId: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useQuery({
    enabled,
    queryKey: iamKeys.roleBindingList(teamId),
    queryFn: async ({ signal }) => {
      const { role_bindings: roleBindings } =
        await authenticatedRequest<RoleBindingsListWireResponse>({
        method: "GET",
        path: `/iam/role-bindings?${new URLSearchParams({ team_id: teamId }).toString()}`,
        signal,
      });
      return roleBindings.map(fromRoleBindingWire);
    },
  });
}

/**
 * `POST /v1/iam/role-bindings` — exactly one of `userId` | `email`
 * (`iam.manage`). Returns the binding with the server's `created`: whether
 * this call inserted it. A 404 `user_not_found` propagates so the modal can
 * offer Invite or Provision.
 */
export function useAddRoleBinding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: IamRoleBindingCreateBody) =>
      fromRoleBindingCreateWireResponse(
        await authenticatedRequest<RoleBindingCreateWireResponse>({
          method: "POST",
          path: "/iam/role-bindings",
          body: toIamRoleBindingWireBody(body),
        }),
      ),
    onSuccess: async (_data, { teamId }) => {
      await invalidateTeamMembership(queryClient, teamId);
    },
  });
}

/**
 * `PATCH /v1/iam/role-bindings/:bindingId` (`iam.manage`) → 200 with the updated
 * binding. 409 `last-owner` (demoting the sole owner) and 409 `role-binding-exists`
 * (member already holds the target role) propagate to the caller.
 */
export function useUpdateRoleBinding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: IamRoleBindingUpdateBody) => {
      const { role_binding: roleBinding } =
        await authenticatedRequest<RoleBindingCreateWireResponse>({
        method: "PATCH",
        path: `/iam/role-bindings/${encodeURIComponent(body.bindingId)}`,
        body: toIamRoleBindingUpdateWireBody(body),
      });
      return fromRoleBindingWire(roleBinding);
    },
    onSuccess: async (_data, { teamId }) => {
      await invalidateTeamMembership(queryClient, teamId);
    },
  });
}

export interface RemoveRoleBindingVariables {
  bindingId: string;
  /** Needed for list invalidation — `DELETE` returns 204 with no body. */
  teamId: string;
}

export function useRemoveRoleBinding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ bindingId }: RemoveRoleBindingVariables) =>
      authenticatedRequest<void>({
        method: "DELETE",
        path: `/iam/role-bindings/${encodeURIComponent(bindingId)}`,
      }),
    onSuccess: async (_data, { teamId }) => {
      await invalidateTeamMembership(queryClient, teamId);
    },
  });
}

export function useInvitations(
  teamId: string,
  status: InvitationStatusFilter = "pending",
) {
  return useQuery({
    queryKey: iamKeys.invitationList(teamId, status),
    queryFn: async ({ signal }) => {
      const { invitations } = await authenticatedRequest<InvitationsListWireResponse>({
        method: "GET",
        path: `/iam/invitations?${new URLSearchParams({ team_id: teamId, status }).toString()}`,
        signal,
      });
      return invitations.map(fromInvitationWire);
    },
  });
}

/**
 * `POST /v1/iam/invitations` (`iam.manage`) — returns the envelope:
 * discriminate on `outcome` (`pending` | `accepted_existing_user` |
 * `already_granted`). The latter two touch role bindings, so both the team's
 * invitation tabs and its member list are invalidated.
 */
export function useCreateInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: IamInvitationCreateBody) =>
      authenticatedRequest<InvitationCreateWireResponse>({
        method: "POST",
        path: "/iam/invitations",
        body: toIamInvitationWireBody(body),
      }).then(fromInvitationCreateWireResponse),
    onSuccess: async (_data, { teamId }) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: iamKeys.invitationLists(teamId),
        }),
        invalidateTeamMembership(queryClient, teamId),
      ]);
    },
  });
}

export interface RevokeInvitationVariables {
  invitationId: string;
  /** Needed for list invalidation — `DELETE` returns 204 with no body. */
  teamId: string;
}

/** Only pending invitations can be revoked. */
export function useRevokeInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ invitationId }: RevokeInvitationVariables) =>
      authenticatedRequest<void>({
        method: "DELETE",
        path: `/iam/invitations/${encodeURIComponent(invitationId)}`,
      }),
    onSuccess: async (_data, { teamId }) => {
      await queryClient.invalidateQueries({
        queryKey: iamKeys.invitationLists(teamId),
      });
    },
  });
}

/**
 * `POST /v1/iam/users` (`iam.manage`) — provisions the account, grants
 * the role binding, and mints a personal API token. Returns the envelope:
 * its `token` is the show-once plaintext PAT, surfaced untouched for the
 * secret modal.
 */
export function useProvisionMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: IamUserProvisionBody) =>
      authenticatedRequest<IamUserProvisionWireResponse>({
        method: "POST",
        path: "/iam/users",
        body: toIamUserProvisionWireBody(body),
      }).then(fromIamUserProvisionWireResponse),
    gcTime: 0,
    onSuccess: async (_data, { teamId }) => {
      await invalidateTeamMembership(queryClient, teamId);
    },
  });
}

/** Handle session expiry here because a 401 unmounts the page before its callback can run. */
export function useRotateServiceAccountToken(callbacks: {
  onSessionEnded: () => void;
}) {
  return useMutation({
    mutationFn: (body: IamUserTokenRotateBody) =>
      authenticatedRequest<IamUserTokenRotateWireResponse>({
        method: "POST",
        path: `/iam/users/${encodeURIComponent(body.userId)}/rotate-token`,
        body: toIamUserTokenRotateWireBody(body),
      }).then(fromIamUserTokenRotateWireResponse),
    gcTime: 0,
    onError: (error) => {
      if (isSessionEnded(error)) {
        callbacks.onSessionEnded();
      }
    },
  });
}
