import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import { botInitial } from "@t3tools/fork-client/bots";
import { DownloadIcon, ExternalLinkIcon, LinkIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { cn } from "../../lib/utils";
import { Collapsed } from "../ui/disclosure";
import { INLINE_ACTION } from "../ui/styles";
import { forkUrl, renewForkAccess, renewStaleForkAccess, useForkAccess } from "../forkApiAccess";
import type { InboxMessage } from "../types";
import {
  cardText,
  forwardEntries,
  isCardSummary,
  looksLikeMarkdown,
  mentionMarkdownExtensions,
  mentionParts,
  nameOrUnknown,
  nestChatListMarkdown,
  shortLink,
  type ForwardEntry,
  type QuoteImage,
} from "./inboxView";

type Mentions = InboxMessage["mentions"];

export function MessageView({
  environmentId,
  channelId,
  message,
  continued = false,
  quote,
  quoteImage = null,
  children,
  post = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly message: InboxMessage;
  /** Follows the same author's message closely, so it drops its header as the chat app does. */
  readonly continued?: boolean;
  /** The message this one answers, shown above it as the chat app does. */
  readonly quote?: string | null;
  /** The answered message's image, previewed beside the quote. */
  readonly quoteImage?: QuoteImage | null;
  /** Leads the row under the message, ahead of its reactions: the follow-ups that start there. */
  readonly children?: ReactNode;
  readonly post?: boolean;
}) {
  const access = useForkAccess(environmentId);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const hasText = message.text.trim().length > 0;
  // A link the text already shows is a link there, not a second line under the message.
  const extraLinks = message.links.filter((link) => !message.text.includes(link));
  const unsupported =
    !hasText &&
    !message.richSummary &&
    message.attachments.length === 0 &&
    message.links.length === 0;
  const reactions = message.reactions ?? [];
  const timestamp = formatDayAwareTimestamp(message.createdAt, timestampFormat);
  // A topic post is long-form, so Markdown typed as plain text renders as the agent's would.
  const typedMarkdown = post && message.format !== "markdown" && looksLikeMarkdown(message.text);
  const markdown = message.format === "markdown" || typedMarkdown;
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
        const path = mediaPath(channelId, message.id, attachment.key);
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
        <p className="max-w-full text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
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
          {timestamp}
        </time>
      </p>
    );
  }
  const author = nameOrUnknown(message.author.name);
  const timeClass = "shrink-0 text-xs text-muted-foreground tabular-nums";
  return (
    <article className="grid min-w-0 grid-cols-[2rem_minmax(0,1fr)] items-start gap-2.5">
      {continued ? (
        <div className="flex h-5.5 items-center justify-end">
          <time
            className={cn(
              "shrink-0 text-2xs whitespace-nowrap text-muted-foreground tabular-nums",
              "opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100",
            )}
            dateTime={message.createdAt}
          >
            {formatShortTimestamp(message.createdAt, timestampFormat)}
          </time>
        </div>
      ) : (
        <AuthorAvatar name={message.author.name} />
      )}
      <div className="flex min-w-0 flex-col items-start gap-1">
        {!continued ? (
          <header className="flex max-w-full min-w-0 items-baseline gap-2">
            <span className="truncate text-sm font-semibold text-foreground">{author}</span>
            <time className={timeClass} dateTime={message.createdAt}>
              {timestamp}
            </time>
            {needsYouMark(message) ? (
              <span className="shrink-0 text-xs font-medium text-primary">@you</span>
            ) : null}
          </header>
        ) : null}
        {quote ? (
          <div className="flex max-w-full min-w-0 items-center gap-1.5 border-s-2 border-muted-foreground/40 ps-2 text-xs text-muted-foreground">
            {quoteImage && access !== null ? (
              <MediaImage
                environmentId={environmentId}
                access={access}
                alt={quoteImage.name}
                path={mediaPath(channelId, quoteImage.messageId, quoteImage.key)}
                thumbnail
              />
            ) : null}
            <span className="truncate">{quote}</span>
          </div>
        ) : null}
        {body}
        {children || reactions.length > 0 ? (
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1">
            {children}
            {reactions.length > 0 ? <Reactions reactions={reactions} /> : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function AuthorAvatar({ name }: { readonly name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-8 items-center justify-center rounded-md bg-foreground/8 text-xs font-semibold text-foreground/75"
    >
      {botInitial(name)}
    </span>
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
  const entries = forwardEntries(title, text);
  const body = isCardSummary(title) ? cardText(text) : text.trim();
  return (
    // One rail holds the title and the content, so the card reads as a single quoted block.
    <div className="flex max-w-full min-w-0 flex-col gap-1 border-s-2 border-border ps-2.5 text-sm">
      <p className="font-medium whitespace-pre-wrap wrap-anywhere">{title}</p>
      {entries ? (
        <Collapsed>
          <ForwardedMessages entries={entries} links={links} mentions={mentions} />
        </Collapsed>
      ) : body ? (
        <Collapsed>
          <p className="text-muted-foreground whitespace-pre-wrap wrap-anywhere">
            <LinkedText text={body} links={links} mentions={mentions} />
          </p>
        </Collapsed>
      ) : null}
      {openUrl ? (
        <div className="flex items-center text-xs">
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

/** A forwarded chat as the chat app lists it: each speaker, then what they said or sent. */
function ForwardedMessages({
  entries,
  links,
  mentions,
}: {
  readonly entries: ReadonlyArray<ForwardEntry>;
  readonly links: ReadonlyArray<string>;
  readonly mentions: Mentions;
}) {
  return (
    <ol className="flex min-w-0 flex-col gap-1">
      {entries.map((entry, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- entries are positional and never reorder
        <li key={index} className="min-w-0 whitespace-pre-wrap wrap-anywhere">
          <span className="font-medium text-foreground">{entry.author}</span>
          {entry.time ? (
            <span className="ms-1.5 text-xs text-muted-foreground tabular-nums">{entry.time}</span>
          ) : null}
          {entry.card === null ? (
            <span className="text-muted-foreground">
              {": "}
              <LinkedText text={entry.text} links={links} mentions={mentions} />
            </span>
          ) : (
            <span className="mt-0.5 flex min-w-0 flex-col gap-0.5 rounded-lg bg-foreground/5 px-2.5 py-1.5">
              <span className="text-2xs font-medium text-muted-foreground">Card</span>
              {entry.card ? (
                <span className="text-muted-foreground">
                  <LinkedText text={entry.card} links={links} mentions={mentions} />
                </span>
              ) : null}
            </span>
          )}
        </li>
      ))}
    </ol>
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
          part.mention.self ? "rounded bg-primary/12 px-1 font-medium text-primary" : "text-primary"
        }
      >
        {part.text}
      </span>
    ) : (
      part.text
    ),
  );
}

/**
 * Mentions me without the adapter marking my name in the text, so the header says "@you".
 * Such a message keeps its header rather than joining the one above it.
 */
export const needsYouMark = (message: InboxMessage) =>
  message.mentionsSelf && !(message.mentions?.some((mention) => mention.isSelf) ?? false);

/** Feishu's adapter writes join/leave notices as author "1" with only a summary line. */
const SYSTEM_AUTHOR_ID = "1";

export function isSystemNotice(message: InboxMessage): boolean {
  return (
    message.author.id === SYSTEM_AUTHOR_ID &&
    message.text.trim().length === 0 &&
    message.attachments.length === 0 &&
    message.links.length === 0 &&
    !!message.richSummary
  );
}

const VIDEO_NAME = /\.(mp4|mov|m4v|webm)$/i;

const mediaPath = (channelId: string, messageId: string, key: string) =>
  `/inbox/media?${new URLSearchParams({ channelId, messageId, key }).toString()}`;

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
  thumbnail = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly access: DeviceHubAccess;
  readonly alt: string;
  readonly path: string;
  /** A small square, as a quote shows the image it answers; the quote's text already names it. */
  readonly thumbnail?: boolean;
}) {
  const [renewed, setRenewed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  if (failed)
    return thumbnail ? null : (
      <span className="text-xs text-muted-foreground">Image: {alt} (not loaded)</span>
    );
  const src = forkUrl(access, path);
  return (
    <>
      <button
        type="button"
        aria-label={`Expand ${alt}`}
        className={cn(
          "max-w-full shrink-0 cursor-zoom-in",
          thumbnail ? "rounded-sm" : "rounded-xl",
        )}
        onClick={() => setExpanded(true)}
      >
        <img
          alt={alt}
          loading="lazy"
          className={
            thumbnail
              ? "size-6 rounded-sm border border-border/60 object-cover"
              : "max-h-72 max-w-full rounded-xl border border-border/60 object-contain"
          }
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
