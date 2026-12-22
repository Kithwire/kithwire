import type { OperatorRole, RoleGrant } from "@/api/types";

/** The grants with the Application's role set, or removed when `role` is undefined. */
export function withRole(
  grants: readonly RoleGrant[],
  applicationId: string,
  role: OperatorRole | undefined,
): RoleGrant[] {
  const others = grants.filter(
    (grant) => grant.application_id !== applicationId,
  );
  if (role === undefined) return others;
  const current = grants.find(
    (grant) => grant.application_id === applicationId,
  );
  return [
    ...others,
    {
      application_id: applicationId,
      role,
      content_read: current?.content_read ?? false,
    },
  ];
}

/** The grants with Content read set on the Application's existing role. */
export function withContentRead(
  grants: readonly RoleGrant[],
  applicationId: string,
  contentRead: boolean,
): RoleGrant[] {
  return grants.map((grant) =>
    grant.application_id === applicationId
      ? { ...grant, content_read: contentRead }
      : grant,
  );
}
