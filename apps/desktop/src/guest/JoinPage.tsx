// What an invite link opens in a browser (ADR 048): who invites to which team, and how to
// get in: install the app, paste the link. Opening the page uses nothing up.

import { Check, Copy } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import logo from "../assets/brand/logo.svg";
import { Button } from "../components/ui";
import { until } from "../lib/shareLinks";
import { invitesYou, ROLE_HINT, ROLE_LABEL } from "../lib/team";
import type { MemberRole } from "../lib/types";

const DOWNLOADS = "https://github.com/AlexanderJacquot/task-master/releases/latest";

/** `InvitePreview` of the core, as `GET /team/invite` answers it. */
interface Invite {
  team: string;
  invited_by: string;
  name: string;
  role: MemberRole;
  expires_at: number;
  for_device: boolean;
}

type State =
  | { kind: "loading" }
  | { kind: "open"; invite: Invite }
  /** Used, revoked or expired; or never an invite. */
  | { kind: "gone" }
  | { kind: "failed"; message: string };

async function ask(token: string): Promise<State> {
  try {
    const resp = await fetch("/team/invite", { headers: { authorization: `Bearer ${token}` } });
    if (resp.ok) return { kind: "open", invite: (await resp.json()) as Invite };
    if ([400, 401, 403, 404, 410].includes(resp.status)) return { kind: "gone" };
    return { kind: "failed", message: `the server answered ${resp.status}` };
  } catch (err) {
    return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
  }
}

export function JoinPage({ token, link }: { token: string; link: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    if (!token) return;
    let live = true;
    void ask(token).then((next) => live && setState(next));
    return () => {
      live = false;
    };
  }, [token]);

  let body: ReactNode;
  if (!token) {
    body = (
      <p>This link is incomplete: copy the whole link you were sent, including what follows #.</p>
    );
  } else if (state.kind === "loading") {
    body = <p role="status">Asking the server…</p>;
  } else if (state.kind === "gone") {
    body = (
      <>
        <h1 className="font-medium text-[22px] text-ink">This invite no longer works</h1>
        <p>
          It was already used, was revoked, or has expired. Ask whoever sent it for a new link. If
          you joined with it, open the app: you are in.
        </p>
      </>
    );
  } else if (state.kind === "failed") {
    body = <p>The invite could not be read: {state.message}. Try again in a moment.</p>;
  } else {
    body = <Open invite={state.invite} link={link} />;
  }
  return (
    <main className="flex min-h-dvh justify-center bg-canvas px-6 py-14 text-ink-2">
      <div className="flex w-full max-w-lg flex-col gap-5 text-[15px] leading-relaxed">
        <img src={logo} alt="Task Master" width={44} height={44} />
        {body}
      </div>
    </main>
  );
}

function Open({ invite, link }: { invite: Invite; link: string }) {
  const { team, invited_by, name, role, for_device } = invite;
  return (
    <>
      <div>
        <h1 className="font-medium text-[24px] text-ink leading-tight">
          {for_device ? `Add a device to ${team}` : `${invitesYou(invited_by)} ${team}`}
        </h1>
        <p className="mt-2">
          {for_device ? (
            <>This link signs in another computer as {name}.</>
          ) : (
            <>
              You join as <span className="text-ink">{name}</span>.{" "}
              <span className="text-ink">{ROLE_LABEL[role]}</span>: {ROLE_HINT[role].toLowerCase()}.
            </>
          )}{" "}
          It works once and expires {until(invite.expires_at, Date.now())}.
        </p>
      </div>
      <ol className="flex flex-col gap-4">
        <Step n={1} title="Install Task Master">
          <p>
            For macOS, Windows or Linux:{" "}
            <a
              href={DOWNLOADS}
              target="_blank"
              rel="noreferrer"
              className="text-accent hover:underline"
            >
              download it here
            </a>
            . Skip this if you have it.
          </p>
        </Step>
        <Step n={2} title="Copy this link">
          <CopyLink link={link} />
        </Step>
        <Step n={3} title="Paste it in the app">
          <p>
            Open Settings → Team, paste it under “Invite link”, name your device and choose Join. If
            your app already syncs with another server, disconnect from it there first. Your own
            tasks stay yours: the team sees only what is in the team.
          </p>
        </Step>
      </ol>
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-px grid size-6 shrink-0 place-items-center rounded-full bg-accent/15 font-medium text-[13px] text-accent">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
        <h2 className="font-medium text-ink">{title}</h2>
        {children}
      </div>
    </li>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  // No clipboard on a page served without TLS: the link shows, to copy by hand.
  const [byHand, setByHand] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setByHand(true);
    }
  };
  return (
    <>
      <Button size="sm" variant="primary" onClick={() => void copy()}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {copied ? "Copied" : "Copy the link"}
      </Button>
      {byHand && (
        <p className="w-full select-all break-all rounded-lg border border-line bg-surface p-2 font-mono text-[12px]">
          {link}
        </p>
      )}
    </>
  );
}
