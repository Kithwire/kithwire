import React, { useCallback, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Alert,
  findNodeHandle,
  Platform,
  Pressable,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import {
  KithwireIcon,
  useFontScaleKey,
  useTheme,
  useTypingIndicator,
  useUpload,
} from "@kithwire/chat-react-native";
import { UploadStatus } from "../UploadStatus";
import { type PickedFile, pickDocument, pickPhoto } from "./pick-attachment";
import { useChatStyles } from "./styles";

function refocusNode(node: unknown) {
  if (!node) return;
  const tag = findNodeHandle?.(node as never);
  if (typeof tag === "number" && tag > 0) {
    AccessibilityInfo.setAccessibilityFocus?.(tag);
  }
}

/** Text input with typing signals, an attachment picker and a send button. */
export function Composer({
  channelId,
  connected,
  onSend,
}: {
  channelId: string;
  connected: boolean;
  onSend: (text: string) => void;
}) {
  const theme = useTheme();
  const styles = useChatStyles();
  const fontScaleKey = useFontScaleKey();
  const inputRef = useRef<TextInput>(null);
  const attachRef = useRef<View>(null);
  const [draft, setDraft] = useState("");
  const [promptHeight, setPromptHeight] = useState(0);
  const inputSize = useInputSize(styles.input, draft, promptHeight);
  const { startTyping, stopTyping } = useTypingIndicator(channelId);
  const { uploading, error, uploadAndSend, retry, dismiss } =
    useUpload(channelId);
  const refocusAttach = useCallback(() => {
    setTimeout(() => refocusNode(attachRef.current), 150);
  }, []);
  const attach = useAttachmentChooser(uploadAndSend, refocusAttach);
  const canSend = connected && draft.trim().length > 0;

  const handleChange = (value: string) => {
    setDraft(value);
    if (value.length > 0) startTyping();
    else stopTyping();
  };
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
    stopTyping();
    inputRef.current?.focus?.();
    refocusNode(inputRef.current);
  };

  return (
    <>
      <UploadStatus
        uploading={uploading}
        error={error}
        onRetry={connected ? retry : undefined}
        onDismiss={dismiss}
      />
      <View style={styles.composer}>
        <Pressable
          ref={attachRef}
          accessibilityLabel="Attach file"
          accessibilityRole="button"
          accessibilityState={{ disabled: uploading || !connected }}
          onPress={attach}
          disabled={uploading || !connected}
          style={({ pressed }) => [
            styles.attachButton,
            (uploading || !connected) && styles.sendButtonDisabled,
            pressed && styles.sendButtonPressed,
          ]}
        >
          <KithwireIcon name={uploading ? "pending" : "attach"} />
        </Pressable>
        <View
          style={{ flex: 1 }}
          accessible={!connected ? true : undefined}
          accessibilityLabel={!connected ? "Message" : undefined}
          accessibilityState={!connected ? { disabled: true } : undefined}
          pointerEvents={connected ? "auto" : "none"}
        >
          {Platform.OS === "ios" && (
            <Text
              key={`hooks-prompt-${fontScaleKey}`}
              accessible={false}
              accessibilityElementsHidden
              pointerEvents="none"
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                opacity: 0,
                fontSize: styles.input.fontSize,
                marginHorizontal: styles.input.paddingHorizontal,
              }}
              onLayout={({ nativeEvent }) =>
                setPromptHeight(Math.ceil(nativeEvent.layout.height))
              }
            >
              Type a message
            </Text>
          )}
          <TextInput
            ref={inputRef}
            style={[
              styles.input,
              inputSize,
              !connected && styles.inputDisabled,
            ]}
            accessibilityLabel="Message"
            accessibilityElementsHidden={!connected}
            importantForAccessibility={
              connected ? "auto" : "no-hide-descendants"
            }
            accessibilityState={{ disabled: !connected }}
            multiline
            placeholder="Type a message"
            placeholderTextColor={theme.palette.textMuted}
            value={draft}
            onChangeText={handleChange}
            onBlur={stopTyping}
            editable={connected}
            returnKeyType="default"
            blurOnSubmit={false}
          />
        </View>
        <SendButton enabled={canSend} onPress={send} />
      </View>
    </>
  );
}

// Leave room for a scaled (possibly wrapped) prompt when an empty iOS field resets after a multiline send.
function useInputSize(
  input: ReturnType<typeof useChatStyles>["input"],
  draft: string,
  promptHeight: number,
) {
  const { fontScale } = useWindowDimensions();
  const minHeight = Math.max(
    input.minHeight,
    Math.ceil(input.lineHeight * fontScale) + 2 * input.paddingVertical,
    promptHeight > 0 ? promptHeight + 2 * input.paddingVertical : 0,
  );
  return {
    minHeight,
    maxHeight: Math.max(minHeight, input.maxHeight),
    ...(Platform.OS === "ios" && !draft && { height: minHeight }),
  };
}

function SendButton({
  enabled,
  onPress,
}: {
  enabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const styles = useChatStyles();
  return (
    <Pressable
      accessibilityLabel="Send message"
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      onPress={onPress}
      disabled={!enabled}
      style={({ pressed }) => [
        styles.sendButton,
        !enabled && styles.sendButtonDisabled,
        pressed && enabled && styles.sendButtonPressed,
      ]}
    >
      <KithwireIcon
        name="send"
        color={
          enabled ? theme.palette.bubbleOutgoingText : theme.palette.textMuted
        }
      />
    </Pressable>
  );
}

/** Asks for a photo or a document, then uploads and sends it. */
function useAttachmentChooser(
  upload: (file: PickedFile) => unknown,
  onReturnFocus: () => void,
) {
  return useCallback(() => {
    const choose = (picker: () => Promise<PickedFile | null>) => async () => {
      try {
        const file = await picker();
        if (file) upload(file);
      } catch (error) {
        Alert.alert(
          "Error",
          error instanceof Error ? error.message : "Could not open the picker",
        );
      } finally {
        onReturnFocus();
      }
    };
    Alert.alert(
      "Attach",
      "Choose file type",
      [
        { text: "Photo", onPress: choose(pickPhoto) },
        { text: "Document", onPress: choose(pickDocument) },
        { text: "Cancel", style: "cancel", onPress: onReturnFocus },
      ],
      { cancelable: true, onDismiss: onReturnFocus },
    );
  }, [upload, onReturnFocus]);
}
