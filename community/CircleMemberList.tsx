import type { SharedCircleMember } from "@/lib/api/communities";
import { labelledMemberGroups, memberInitials, rolePresentation } from "@/lib/circle-admin";

/**
 * Labelled member list, shaped like the reference group "People" page: members
 * grouped by role, highest authority first, each row carrying its role label and
 * what that label is allowed to do.
 *
 * Two surfaces use this component — the admin sheet's Members tab and the Circle
 * page's member panel — so labels can never disagree between them. Role actions
 * appear only when the caller passes a handler, which is how the UI keeps a
 * curator from seeing steward-only controls.
 */

interface Props {
  members: readonly SharedCircleMember[];
  /** Role menu for stewards on shared Circles; omitted everywhere else. */
  canChangeRoles?: boolean;
  onChangeRole?: (username: string, role: "curator" | "contributor" | "observer") => void;
  onTransferStewardship?: (username: string) => void;
  /** Circle-scoped moderation actions; the server remains the authority. */
  canModerateMembers?: boolean;
  protectedUsernames?: readonly string[];
  onRemoveMember?: (username: string) => void;
  onBanMember?: (username: string) => void;
  /** Disable member actions while an admin/moderation mutation is in flight. */
  isBusy?: boolean;
  busyUsername?: string | null;
  /** Shown when the directory is empty or unreachable. */
  emptyMessage?: string;
}

export function CircleMemberList({
  members,
  canChangeRoles = false,
  onChangeRole,
  onTransferStewardship,
  canModerateMembers = false,
  protectedUsernames = [],
  onRemoveMember,
  onBanMember,
  isBusy = false,
  busyUsername = null,
  emptyMessage = "No members to list yet.",
}: Props) {
  const groups = labelledMemberGroups(members);

  if (groups.length === 0) {
    return (
      <div className="rounded-[16px] border border-dashed p-5">
        <p className="text-sm text-muted-foreground">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {groups.map((group) => (
        <section key={group.role} className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">
              {group.presentation.label}s
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {group.members.length}
              </span>
            </h4>
            <span className="text-[11px] text-muted-foreground">
              {group.presentation.capability}
            </span>
          </div>
          <ul className="rounded-[16px] border divide-y">
            {group.members.map((member) => {
              const presentation = rolePresentation(member.role);
              const isSteward = presentation.label === "Steward";
              const isProtected = isSteward || protectedUsernames.includes(member.username);
              const rowBusy = isBusy || busyUsername === member.username;
              return (
                <li key={member.username} className="flex items-center gap-3 p-3">
                  <span
                    aria-hidden="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
                  >
                    {memberInitials(member.displayName || member.username)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{member.displayName}</p>
                    <p className="truncate text-xs text-muted-foreground">@{member.username}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${presentation.chipClass}`}
                  >
                    {presentation.label}
                  </span>
                  {canModerateMembers && member.membershipStatus === "active" && !isProtected && (
                    <div className="flex shrink-0 items-center gap-1">
                      {onRemoveMember && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          aria-busy={busyUsername === member.username || undefined}
                          className="rounded-md border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed"
                          aria-label={`Remove @${member.username} from Circle`}
                          onClick={() => onRemoveMember(member.username)}
                        >
                          Remove
                        </button>
                      )}
                      {onBanMember && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          aria-busy={busyUsername === member.username || undefined}
                          className="rounded-md border border-destructive/30 px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/5 disabled:opacity-50 disabled:cursor-not-allowed"
                          aria-label={`Ban @${member.username} from Circle`}
                          onClick={() => onBanMember(member.username)}
                        >
                          Ban
                        </button>
                      )}
                    </div>
                  )}
                  {canChangeRoles && onChangeRole && !isSteward && (
                    <select
                      aria-label={`Role for @${member.username}`}
                      disabled={rowBusy}
                      aria-busy={busyUsername === member.username || undefined}
                      className="shrink-0 rounded-md border bg-background px-2 py-1 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      value={
                        group.role === "curator" ||
                        group.role === "contributor" ||
                        group.role === "observer"
                          ? group.role
                          : "contributor"
                      }
                      onChange={(event) => {
                        const next = event.target.value;
                        if (next === "steward") {
                          onTransferStewardship?.(member.username);
                          return;
                        }
                        if (next === "curator" || next === "contributor" || next === "observer") {
                          onChangeRole(member.username, next);
                        }
                      }}
                    >
                      <option value="curator">Curator</option>
                      <option value="contributor">Contributor</option>
                      <option value="observer">Observer</option>
                      {onTransferStewardship && <option value="steward">Make steward</option>}
                    </select>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
