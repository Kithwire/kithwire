import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useFontScaleKey } from "../../theme/use-font-scale";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import {
  announceForAccessibility,
  focusAccessibilityNode,
} from "../../utils/a11y";
import type React from "react";
import { useState, useEffect, useRef } from "react";
import {
  View,
  TextInput,
  Pressable,
  Text,
  StyleSheet,
  Platform,
} from "react-native";
import { v4 as uuidv4 } from "uuid";
import type { ChatInputProps } from "../types";
import { KithwireIcon } from "../../components/icons/KithwireIcon";
import { ReplyPreview } from "./ReplyPreview";

export function DefaultChatInput({
  onSend,
  replyTo,
  onCancelReply,
  edit,
  onTypingChange,
  onAttach,
  uploading = false,
  disabled = false,
}: ChatInputProps) {
  const strings = useLocalization();
  const theme = useTheme();
  const styles = makeStyles(theme);
  const fontScaleKey = useFontScaleKey();
  const inputRef = useRef<TextInput>(null);
  const attachRef = useRef<View>(null);
  const editing = edit?.message;
  const [text, setText] = useState(editing?.content ?? "");
  const [promptHeight, setPromptHeight] = useState(0);
  const emptyHeight = Math.max(
    styles.input.minHeight,
    promptHeight +
      2 * (styles.input.paddingVertical + styles.input.borderWidth),
  );

  useEffect(() => {
    setText(editing?.content ?? "");
  }, [editing]);

  const typing = useRef(false);
  // A stop is reported only after a start: an untouched field says nothing.
  const reportTyping = (next: boolean) => {
    if (!next && !typing.current) return;
    typing.current = next;
    onTypingChange?.(next);
  };
  const handleChange = (value: string) => {
    setText(value);
    reportTyping(value.length > 0);
  };
  const canSend = !disabled && text.trim() !== "";

  const handleAttachPress = () => {
    if (!onAttach) return;
    const maybePromise = onAttach() as unknown;
    if (
      maybePromise &&
      typeof (maybePromise as Promise<unknown>).finally === "function"
    ) {
      (maybePromise as Promise<unknown>).finally(() => {
        setTimeout(() => focusAccessibilityNode(attachRef.current), 150);
      });
    }
  };

  const handleSend = () => {
    const content = text.trim();
    if (!content || disabled) return;
    if (edit) {
      edit.onSubmit(content);
      edit.onCancel();
      announceForAccessibility(strings.MESSAGE_SENT);
    } else {
      onSend({ content, clientMsgId: uuidv4(), parentId: replyTo?.id });
      onCancelReply?.();
    }
    setText("");
    reportTyping(false);
    // Keep keyboard and screen-reader focus on the composer when Send disables
    // so Android TalkBack/Tab does not jump back to the header Back button.
    inputRef.current?.focus?.();
    focusAccessibilityNode(inputRef.current);
  };

  return (
    <View testID="chat-input" style={styles.container}>
      {replyTo && <ReplyPreview message={replyTo} onCancel={onCancelReply} />}
      {edit && (
        <View testID="edit-preview" style={styles.editPreview}>
          <Text style={styles.editText} numberOfLines={1}>
            {strings.EDITING(edit.message.content)}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={edit.onCancel}
            style={styles.cancelButton}
          >
            <Text style={styles.cancelText}>{strings.CANCEL}</Text>
          </Pressable>
        </View>
      )}
      <View style={styles.inputRow}>
        {onAttach && (
          <AttachButton
            buttonRef={attachRef}
            onPress={handleAttachPress}
            uploading={uploading}
            disabled={disabled || uploading}
          />
        )}
        <View
          style={styles.field}
          accessible={disabled ? true : undefined}
          accessibilityLabel={
            disabled ? strings.MESSAGE_INPUT_LABEL : undefined
          }
          accessibilityState={disabled ? { disabled: true } : undefined}
          pointerEvents={disabled ? "none" : "auto"}
        >
          {Platform.OS === "ios" && (
            <Text
              key={`prompt-${fontScaleKey}`}
              testID="input-prompt-measure"
              accessible={false}
              accessibilityElementsHidden
              pointerEvents="none"
              style={[
                styles.promptMeasure,
                {
                  marginHorizontal:
                    styles.input.paddingHorizontal + styles.input.borderWidth,
                },
              ]}
              onLayout={({ nativeEvent }) =>
                setPromptHeight(Math.ceil(nativeEvent.layout.height))
              }
            >
              {strings.MESSAGE_INPUT_PLACEHOLDER}
            </Text>
          )}
          <TextInput
            ref={inputRef}
            testID="message-input"
            style={[
              styles.input,
              disabled && styles.inputDisabled,
              // iOS can retain the last multiline measurement until blur.
              Platform.OS === "ios" &&
                !text && {
                  height: emptyHeight,
                  maxHeight: Math.max(styles.input.maxHeight, emptyHeight),
                },
            ]}
            value={text}
            onChangeText={handleChange}
            onBlur={() => reportTyping(false)}
            editable={!disabled}
            accessibilityElementsHidden={disabled}
            importantForAccessibility={
              disabled ? "no-hide-descendants" : "auto"
            }
            accessibilityState={{ disabled }}
            placeholder={strings.MESSAGE_INPUT_PLACEHOLDER}
            placeholderTextColor={theme.palette.textMuted}
            accessibilityLabel={strings.MESSAGE_INPUT_LABEL}
            multiline
          />
        </View>
        <Pressable
          testID="send-button"
          accessibilityRole="button"
          accessibilityLabel={strings.SEND_MESSAGE}
          disabled={!canSend}
          accessibilityState={{ disabled: !canSend }}
          onPress={handleSend}
          style={[
            styles.sendButton,
            canSend ? styles.sendActive : styles.sendDisabled,
          ]}
        >
          <KithwireIcon
            name="send"
            color={
              canSend
                ? theme.palette.bubbleOutgoingText
                : theme.palette.textMuted
            }
          />
        </Pressable>
      </View>
    </View>
  );
}

function AttachButton({
  buttonRef,
  onPress,
  uploading,
  disabled,
}: {
  buttonRef?: React.RefObject<View | null>;
  onPress: () => void;
  uploading: boolean;
  disabled: boolean;
}) {
  const strings = useLocalization();
  const theme = useTheme();
  const { textMuted, text } = theme.palette;
  return (
    <Pressable
      ref={buttonRef}
      testID="attach-button"
      accessibilityRole="button"
      accessibilityLabel={uploading ? strings.UPLOADING : strings.ATTACH_FILE}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      style={makeStyles(theme).attachButton}
    >
      <KithwireIcon
        name={uploading ? "pending" : "attach"}
        color={disabled ? textMuted : text}
      />
    </Pressable>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      borderTopWidth: 1,
      borderTopColor: theme.palette.border,
      backgroundColor: theme.palette.surface,
    },
    editPreview: {
      flexDirection: "row",
      alignItems: "center",
      marginHorizontal: theme.spacing?.md ?? 12,
      marginTop: theme.spacing?.sm ?? 8,
      paddingStart: theme.spacing?.md ?? 12,
      minHeight: 48,
      borderRadius: theme.radius?.control ?? 12,
      backgroundColor: theme.palette.bubbleIncoming,
    },
    editText: {
      flex: 1,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    cancelButton: {
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: theme.spacing?.md ?? 12,
      justifyContent: "center",
    },
    cancelText: {
      color: theme.palette.primary,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
    inputRow: {
      flexDirection: "row",
      alignItems: "flex-end",
      paddingHorizontal: theme.spacing?.md ?? 12,
      paddingVertical: theme.spacing?.sm ?? 8,
    },
    field: { flex: 1 },
    // Measure the localized prompt at the real field width and Dynamic Type
    // size without replacing the focused TextInput after a send.
    promptMeasure: {
      position: "absolute",
      left: 0,
      right: 0,
      opacity: 0,
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
    },
    input: {
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
      minHeight: 48,
      maxHeight: 132,
      color: theme.palette.text,
      paddingHorizontal: theme.spacing?.lg ?? 16,
      paddingVertical: 11,
      backgroundColor: theme.palette.background,
      borderWidth: 1,
      borderColor: theme.palette.controlBorder,
      borderRadius: theme.radius?.pill ?? 24,
    },
    inputDisabled: {
      backgroundColor: theme.palette.bubbleIncoming,
      color: theme.palette.textMuted,
      borderColor: theme.palette.border,
    },
    attachButton: {
      marginEnd: theme.spacing?.sm ?? 8,
      minHeight: 48,
      minWidth: 48,
      alignItems: "center",
      justifyContent: "center",
    },
    sendButton: {
      width: 48,
      height: 48,
      borderRadius: theme.radius?.pill ?? 24,
      marginStart: theme.spacing?.sm ?? 8,
      alignItems: "center",
      justifyContent: "center",
    },
    sendActive: {
      backgroundColor: theme.palette.bubbleOutgoing,
    },
    sendDisabled: {
      backgroundColor: theme.palette.bubbleIncoming,
    },
  }),
);
