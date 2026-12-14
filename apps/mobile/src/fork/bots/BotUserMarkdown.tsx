import { useState, type ComponentProps } from "react";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { splitBotQuotes } from "./botQuotes";

type MarkdownProps = ComponentProps<typeof SelectableMarkdownText>;

export function BotUserMarkdown({ markdown, userMessage = true, ...props }: MarkdownProps) {
  const parts = splitBotQuotes(markdown);
  if (!parts)
    return <SelectableMarkdownText markdown={markdown} userMessage={userMessage} {...props} />;
  return (
    <View className="gap-1">
      {parts.map((part) =>
        part.preview ? (
          <BotMarkdownQuote
            key={part.start}
            preview={part.preview}
            markdown={part.markdown}
            userMessage={userMessage}
            {...props}
          />
        ) : (
          <SelectableMarkdownText
            key={part.start}
            markdown={part.markdown}
            userMessage={userMessage}
            {...props}
          />
        ),
      )}
    </View>
  );
}

function BotMarkdownQuote({ preview, ...props }: MarkdownProps & { readonly preview: string }) {
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="flex-row items-center gap-2 border-s-2 border-md-blockquote-border ps-2"
        onPress={() => setOpen(!open)}
      >
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-user-bubble-foreground">
          {preview}
        </Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={11}
          tintColorClassName="accent-user-bubble-foreground"
        />
      </Pressable>
      {open ? <SelectableMarkdownText {...props} /> : null}
    </View>
  );
}
