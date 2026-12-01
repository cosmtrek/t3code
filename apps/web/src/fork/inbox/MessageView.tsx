import type { EnvironmentId } from "@t3tools/contracts";
import type { DeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import { DownloadIcon, ExternalLinkIcon, LinkIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { Collapsed } from "../ui/disclosure";
import { INLINE_ACTION } from "../ui/styles";
import { forkUrl, renewForkAccess, renewStaleForkAccess, useForkAccess } from "../forkApiAccess";
import { useFormatTimestamp } from "../presentation";
import type { InboxMessage } from "../types";
import {
  looksLikeMarkdown,
  mentionMarkdownExtensions,
  mentionParts,
  nameOrUnknown,
  nestChatListMarkdown,
  shortLink,
} from "./inboxView";

type Mentions = InboxMessage["mentions"];

export function MessageView({
  environmentId,
  channelId,
  message,
  showAuthor,
  continued = false,
  inThread = false,
  quote,
  children,
  toolbar,
  layout = "bubble",
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly message: InboxMessage;
  readonly showAuthor: boolean;
  /** Follows the same author's message closely, so it drops its header as the chat app does. */
  readonly continued?: boolean;
  /** A reply under its root hangs off the thread line, so every author sits on its side. */
  readonly inThread?: boolean;
  /** The message this one answers, shown above it as the chat app does. */
  readonly quote?: string | null;
  /** Leads the row under the message, ahead of its reactions: the follow-ups that start there. */
  readonly children?: ReactNode;
  /** Actions shown beside the message, on its side away from the edge. */
  readonly toolbar?: ReactNode;
  /** `post` is a topic group's: full width, left-aligned, the text without a bubble. */
  readonly layout?: "bubble" | "post";
}) {
  const post = layout === "post";
  const access = useForkAccess(environmentId);
  const formatTimestamp = useFormatTimestamp();
  const self = message.author.isSelf;
  const atEnd = self && !inThread;
  const hasText = message.text.trim().length > 0;
  // A link the text already shows is a link there, not a second line under the bubble.
  const extraLinks = message.links.filter((link) => !message.text.includes(link));
  const unsupported =
    !hasText &&
    !message.richSummary &&
    message.attachments.length === 0 &&
    message.links.length === 0;
  const reactions = message.reactions ?? [];
  // Bare media keeps no frame, as the chat app shows a lone image; a topic post's text has none.
  const frame: "self" | "muted" | "unsupported" | "none" = message.richSummary
    ? "muted"
    : unsupported
      ? "unsupported"
      : post || (!hasText && !quote)
        ? "none"
        : self
          ? "self"
          : "muted";
  // A topic post is long-form, so Markdown typed as plain text renders as the agent's would.
  const typedMarkdown = post && message.format !== "markdown" && looksLikeMarkdown(message.text);
  const markdown = message.format === "markdown" || typedMarkdown;
  // The adapter's list marks my mention in the text itself; without it the header says so.
  const selfMarked = message.mentions?.some((mention) => mention.isSelf) ?? false;
  const media = (
    <>
      {message.attachments.map((attachment) => {
        if (access === null) {
          return (
            <span
              key={attachment.key}
              className="rounded-xl bg-foreground/5 px-3 py-1.5 text-xs text-muted-foreground"
            >
              {attachment.kind === "image" ? "Image" : "File"}: {attachment.name}
            </span>
          );
        }
        const path = `/inbox/media?${new URLSearchParams({ channelId, messageId: message.id, key: attachment.key }).toString()}`;
        if (attachment.kind === "image") {
          return (
            <MediaImage
              key={attachment.key}
              environmentId={environmentId}
              access={access}
              alt={attachment.name}
              path={path}
            />
          );
        }
        return (
          <div key={attachment.key} className="flex max-w-full min-w-0 flex-col gap-1">
            {VIDEO_NAME.test(attachment.name) ? (
              <MediaVideo environmentId={environmentId} access={access} path={path} />
            ) : null}
            <MediaLink
              environmentId={environmentId}
              access={access}
              name={attachment.name}
              path={path}
            />
          </div>
        );
      })}
      {extraLinks.length > 0 ? (
        <ul className="flex max-w-full min-w-0 flex-wrap gap-1 text-xs">
          {extraLinks.map((link) => (
            <li key={link} className="min-w-0">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <a
                      className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors duration-120 hover:bg-foreground/5 hover:text-foreground"
                      href={link}
                      target="_blank"
                      rel="noreferrer noopener"
                    />
                  }
                >
                  <LinkIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{shortLink(link)}</span>
                </TooltipTrigger>
                <TooltipPopup side="top" className="max-w-md break-all">
                  {link}
                </TooltipPopup>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
  const body = (
    <>
      {message.richSummary ? (
        <RichCard
          title={message.richSummary}
          text={message.text}
          links={message.links}
          mentions={message.mentions}
          openUrl={message.openUrl ?? null}
        />
      ) : hasText && markdown ? (
        <ChatMarkdown
          text={nestChatListMarkdown(message.text)}
          cwd={undefined}
          headingLevelOffset={3}
          extensions={mentionMarkdownExtensions(message.mentions)}
          // Typed text keeps its line breaks, and its HTML stays text.
          lineBreaks={typedMarkdown}
          parseRawHtml={!typedMarkdown}
          className="text-sm"
        />
      ) : hasText ? (
        <p className="max-w-full text-sm whitespace-pre-wrap wrap-anywhere">
          <LinkedText text={message.text} links={message.links} mentions={message.mentions} />
          {message.editedAt ? <EditedMark /> : null}
        </p>
      ) : null}
      {message.editedAt && (markdown || !hasText || message.richSummary) ? <EditedMark /> : null}
      {media}
      {unsupported ? (
        <p className="text-xs text-muted-foreground">
          Unsupported message
          {message.openUrl ? (
            <>
              {" · "}
              <a
                className={INLINE_ACTION}
                href={message.openUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                Open in app
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </>
  );
  if (isSystemNotice(message)) {
    return (
      <p className="self-center px-3 text-center text-xs text-muted-foreground">
        {message.richSummary} ·{" "}
        <time className="text-muted-foreground/70 tabular-nums" dateTime={message.createdAt}>
          {formatTimestamp(message.createdAt)}
        </time>
      </p>
    );
  }
  return (
    <article
      className={cn(
        "relative flex min-w-0 flex-col gap-1",
        post
          ? "items-start self-stretch"
          : // Room beside the bubble for the toolbar, as the chat app leaves it.
            [
              toolbar ? "max-w-[min(85%,calc(100%-9rem))]" : "max-w-[85%]",
              atEnd ? "items-end self-end" : "items-start self-start",
            ],
      )}
    >
      <header
        className={cn(
          "flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground",
          // As the chat app: a run of one speaker, and my own side, carry no header.
          (continued || (atEnd && !post)) && !(message.mentionsSelf && !selfMarked) && "sr-only",
        )}
      >
        {showAuthor && (post || !atEnd) ? (
          <span className="truncate font-medium text-foreground">
            {nameOrUnknown(message.author.name)}
          </span>
        ) : null}
        <time
          className={cn(
            "shrink-0 text-muted-foreground/70 tabular-nums",
            !post &&
              "opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100",
          )}
          dateTime={message.createdAt}
        >
          {formatTimestamp(message.createdAt)}
        </time>
        {message.mentionsSelf && !selfMarked ? (
          <span className="shrink-0 font-medium text-primary">@you</span>
        ) : null}
      </header>
      {/* The toolbar sits level with the bubble's top, not the name above it. */}
      <div className="relative max-w-full min-w-0">
        {toolbar ? (
          <div className={cn("absolute top-0 z-10", atEnd ? "end-full me-1" : "start-full ms-1")}>
            {toolbar}
          </div>
        ) : null}
        {frame === "none" ? (
          <>
            {quote ? <QuoteLine text={quote} /> : null}
            {body}
          </>
        ) : (
          // Quote, content, and media are one message, so they share one frame as the chat app draws it.
          <div
            className={cn(
              "flex max-w-full min-w-0 flex-col items-start gap-1.5 text-sm",
              frame === "unsupported"
                ? "rounded-lg bg-foreground/5 px-3 py-1.5"
                : [
                    "rounded-lg px-3 py-2",
                    frame === "self"
                      ? "bg-primary/12 text-foreground"
                      : "bg-message text-message-foreground",
                  ],
            )}
          >
            {quote ? <QuoteLine text={quote} /> : null}
            {body}
          </div>
        )}
      </div>
      {children || reactions.length > 0 ? (
        <div
          className={cn(
            "flex max-w-full min-w-0 flex-wrap items-center gap-1",
            atEnd && !post && "justify-end",
          )}
        >
          {children}
          {reactions.length > 0 ? <Reactions reactions={reactions} /> : null}
        </div>
      ) : null}
    </article>
  );
}

function QuoteLine({ text }: { readonly text: string }) {
  return (
    <p className="max-w-full truncate border-s-2 border-muted-foreground/40 ps-2 text-xs text-muted-foreground">
      {text}
    </p>
  );
}

function EditedMark() {
  return <span className="ms-1 text-xs text-muted-foreground/70">(edited)</span>;
}

/**
 * Each reaction as the chat app draws it: the emoji, then who reacted. The list flows into the
 * row under the message so its pills wrap with the follow-up markers ahead of them.
 */
function Reactions({ reactions }: { readonly reactions: NonNullable<InboxMessage["reactions"]> }) {
  return (
    <ul aria-label="Reactions" className="contents">
      {reactions.map((reaction) => {
        const names = reaction.users.slice(0, 3).join(", ");
        const more = reaction.count - Math.min(reaction.users.length, 3);
        return (
          <li
            key={reaction.key}
            className={cn(
              "inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 text-xs",
              reaction.includesSelf ? "bg-primary/12" : "bg-foreground/5",
            )}
          >
            <span className="shrink-0">{reaction.emoji ?? reaction.key}</span>
            <span className="truncate text-muted-foreground">
              {names}
              {!names || more > 0 ? (
                <span className="text-muted-foreground/70 tabular-nums">
                  {names ? ` +${more}` : reaction.count}
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Forwards and cards: the adapter flattens the body into `text`, so it reads as the card's
 * content under its title, clamped as the chat app's preview is.
 */
function RichCard({
  title,
  text,
  links,
  mentions,
  openUrl,
}: {
  readonly title: string;
  readonly text: string;
  readonly links: ReadonlyArray<string>;
  readonly mentions: Mentions;
  readonly openUrl: string | null;
}) {
  const body = text.trim();
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1">
      <p className="border-s-2 border-border ps-2 font-medium leading-tight whitespace-pre-wrap wrap-anywhere">
        {title}
      </p>
      {body ? (
        <Collapsed>
          <p className="ps-2.5 text-muted-foreground whitespace-pre-wrap wrap-anywhere">
            <LinkedText text={body} links={links} mentions={mentions} />
          </p>
        </Collapsed>
      ) : null}
      {openUrl ? (
        <div className="flex items-center ps-2.5 text-xs">
          <a
            className={cn(INLINE_ACTION, "inline-flex items-center gap-1")}
            href={openUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            Open in app <ExternalLinkIcon className="size-3.5" />
          </a>
        </div>
      ) : null}
    </div>
  );
}

function LinkedText({
  text,
  links,
  mentions,
}: {
  readonly text: string;
  readonly links: ReadonlyArray<string>;
  readonly mentions: Mentions;
}) {
  const known = links.filter((link) => link.length > 0 && text.includes(link));
  if (known.length === 0) return <MentionedText text={text} mentions={mentions} />;
  // Longest first, so a link that contains another is matched whole.
  const pattern = new RegExp(
    `(${known
      .toSorted((left, right) => right.length - left.length)
      .map((link) => link.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")})`,
  );
  return text.split(pattern).map((part, index) =>
    index % 2 === 1 ? (
      <a
        // oxlint-disable-next-line react/no-array-index-key -- parts are positional and never reorder
        key={index}
        className="text-info-foreground underline-offset-2 hover:underline"
        href={part}
        target="_blank"
        rel="noreferrer noopener"
      >
        {part}
      </a>
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- parts are positional and never reorder
      <MentionedText key={index} text={part} mentions={mentions} />
    ),
  );
}

function MentionedText({ text, mentions }: { readonly text: string; readonly mentions: Mentions }) {
  return mentionParts(text, mentions).map((part, index) =>
    part.mention ? (
      <span
        // oxlint-disable-next-line react/no-array-index-key -- parts are positional and never reorder
        key={index}
        className={
          part.mention.self ? "rounded bg-primary px-1 text-primary-foreground" : "text-primary"
        }
      >
        {part.text}
      </span>
    ) : (
      part.text
    ),
  );
}

/** Feishu's adapter writes join/leave notices as author "1" with only a summary line. */
const SYSTEM_AUTHOR_ID = "1";

function isSystemNotice(message: InboxMessage): boolean {
  return (
    message.author.id === SYSTEM_AUTHOR_ID &&
    message.text.trim().length === 0 &&
    message.attachments.length === 0 &&
    message.links.length === 0 &&
    !!message.richSummary
  );
}

const VIDEO_NAME = /\.(mp4|mov|m4v|webm)$/i;

/** The server names the download from `name`; `download` alone is ignored across origins. */
function MediaLink({
  environmentId,
  access,
  name,
  path,
}: {
  readonly environmentId: EnvironmentId;
  readonly access: DeviceHubAccess;
  readonly name: string;
  readonly path: string;
}) {
  const renew = () => renewStaleForkAccess(environmentId, access);
  return (
    <a
      className={cn(
        INLINE_ACTION,
        "inline-flex max-w-full min-w-0 items-center gap-1.5 self-start rounded-xl bg-foreground/5 px-3 py-1.5 text-xs",
      )}
      href={forkUrl(access, `${path}&${new URLSearchParams({ name }).toString()}`)}
      download={name}
      target="_blank"
      rel="noreferrer noopener"
      onPointerEnter={renew}
      onFocus={renew}
    >
      <DownloadIcon className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </a>
  );
}

/** Loads nothing until played, so a chat full of videos costs no bandwidth. */
function MediaVideo({
  environmentId,
  access,
  path,
}: {
  readonly environmentId: EnvironmentId;
  readonly access: DeviceHubAccess;
  readonly path: string;
}) {
  const [renewed, setRenewed] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <video
      controls
      preload="none"
      className="max-h-72 max-w-full rounded-xl border border-border/60"
      src={forkUrl(access, path)}
      onError={() => {
        if (renewed) {
          setFailed(true);
          return;
        }
        setRenewed(true);
        renewForkAccess(environmentId);
      }}
    />
  );
}

/** The URL carries a ticket that can expire; one failed load renews it and tries once more. */
function MediaImage({
  environmentId,
  access,
  alt,
  path,
}: {
  readonly environmentId: EnvironmentId;
  readonly access: DeviceHubAccess;
  readonly alt: string;
  readonly path: string;
}) {
  const [renewed, setRenewed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  if (failed)
    return <span className="text-xs text-muted-foreground">Image: {alt} (not loaded)</span>;
  const src = forkUrl(access, path);
  return (
    <>
      <button
        type="button"
        aria-label={`Expand ${alt}`}
        className="max-w-full cursor-zoom-in rounded-xl"
        onClick={() => setExpanded(true)}
      >
        <img
          alt={alt}
          loading="lazy"
          className="max-h-72 max-w-full rounded-xl border border-border/60 object-contain"
          src={src}
          onError={() => {
            if (renewed) {
              setFailed(true);
              return;
            }
            setRenewed(true);
            renewForkAccess(environmentId);
          }}
        />
      </button>
      {expanded ? (
        <ExpandedImageDialog
          preview={{ images: [{ src, name: alt }], index: 0 }}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </>
  );
}
