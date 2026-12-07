// The agents' faces: bot-avatars' plush fabric bodies, one permanent shape and colour per role
// (lib/research/identity.ts). The Generalist, the collaborator of Manual and Auto, is the blue
// circle. Instances of one role share its face; their names tell them apart, and a label always
// goes with a face, so nothing depends on seeing colour. People are never shown this way: they
// keep their initials.

import { BotAvatar } from "bot-avatars";
import { identityOf, SHAPE_RENDERING } from "../../lib/research/identity";
import { roleFromName, ROLES, type RoleId } from "../../lib/research/roles";
import { useTheme } from "../../lib/theme";
import { cn } from "../ui/cn";

/**
 * What the agent is doing, as its face shows it. It hops and spins while working; blinks and looks
 * about while idle, queued or waiting on another's result; holds still, eyes open, once suspended
 * or completed; and fades once it failed or was retired. Every shape does all of this alike. Only
 * a face shown on its own dozes ("asleep": no model to work with yet): beside a name it is too
 * small for closed eyes to show, and a dozing face would look as if it had none.
 */
export type AvatarState = "idle" | "working" | "queued" | "waiting" | "suspended" | "completed" | "failed" | "retired" | "asleep";

/** The role an older seminar's member played, from its name ("Prover 2", "Librarian"). */
export function roleOfMember(name: string): RoleId {
  return roleFromName(name) ?? "domain-specialist";
}

export function AgentAvatar({
  role,
  size = 24,
  state = "idle",
  still = false,
  playful = false,
  label,
}: {
  role: RoleId;
  size?: number;
  state?: AvatarState;
  /** Holds on its frame whatever its state: a reply already written. */
  still?: boolean;
  /** Follows the pointer with its eyes and hops when clicked. Only where it stands alone, as
   *  in an empty conversation: beside a reply it is a sign of who wrote it, not a toy. */
  playful?: boolean;
  /** Read out instead of being hidden, where the agent's name isn't written beside it. */
  label?: string;
}) {
  const theme = useTheme();
  const { shape, color } = identityOf(role);
  const { type, path } = SHAPE_RENDERING[shape];
  const working = state === "working";
  const asleep = state === "asleep";
  const holds = still || state === "suspended" || state === "completed" || state === "failed" || state === "retired";
  // Small faces keep a cleaner edge, so the shape still reads at a glance.
  const small = size < 32;
  return (
    <span
      className={cn("agent-avatar", ROLES[role].family === "council" && "agent-avatar--council", `is-${state}`)}
      style={{ width: size, height: size }}
      data-shape={shape}
    >
      <BotAvatar
        type={type}
        path={path}
        shading="fabric"
        color={color}
        size={size}
        state={working ? "working" : asleep ? "sleeping" : "default"}
        paused={holds && !working}
        theme={theme}
        jumpEvery={working ? 8 : 0}
        interactive={playful}
        furFuzz={small ? 0.5 : undefined}
        furLength={small ? 0.8 : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      />
    </span>
  );
}
