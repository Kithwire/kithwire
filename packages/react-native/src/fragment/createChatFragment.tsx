import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  readByOthersUpTo,
  type Channel,
  type SendMessageParams,
} from "@kithwire/chat-core";
import type { ChatBehaviorProps, ChatFragmentProps } from "./types";
import type { ChatModule } from "../modules/types";
import { DefaultChatHeader } from "../modules/Header/index";
import { DefaultMessageList } from "../modules/MessageList/index";
import { DefaultChatInput } from "../modules/Input/index";
import { ConnectionStatusBanner } from "../components/indicators/ConnectionStatusBanner";
import { UploadErrorNotice } from "../components/indicators/UploadErrorNotice";
import { TypingIndicator } from "../components/indicators/TypingIndicator";
import { useChannelScope } from "../hooks/use-channel-scope";
import { useChannelSender } from "../hooks/useChannelSender";
import { useMessages } from "../hooks/useMessages";
import { usePresence } from "../hooks/usePresence";
import { useReadReceipts } from "../hooks/useReadReceipts";
import { useReadWhileActive } from "../hooks/use-read-while-active";
import { useTypingIndicator } from "../hooks/useTypingIndicator";
import { useUpload } from "../hooks/useUpload";
import { useLocalization } from "../localization/provider";
import { useKithwireChatContext } from "../providers/ChatProvider";
import { usePlatformServices } from "../providers/PlatformServiceProvider";
import { useTheme } from "../providers/ThemeProvider";
import { cacheThemeStyles } from "../theme/cacheThemeStyles";
import type { ChatTheme } from "../theme/types";
import { announceForAccessibility } from "../utils/a11y";

function agentIdsOf(channel: Channel): ReadonlySet<string> {
  return new Set(
    channel.participants
      .filter((participant) => participant.isAgent)
      .map((participant) => participant.userId),
  );
}

/**
 * Picks a photo or document with the provider's file service and uploads it.
 * Without a file service there is nothing to pick with, so there is no `attach`.
 */
function useAttach(channelId: string, enabled: boolean) {
  const strings = useLocalization();
  const files = usePlatformServices()?.file;
  const { uploading, error, uploadAndSend, retry, dismiss } =
    useUpload(channelId);
  const [pickFailed, setPickFailed] = useState(false);
  const [chooserOpen, setChooserOpen] = useState(false);
  const resolveAttachRef = useRef<(() => void) | null>(null);

  const finishAttach = useCallback(() => {
    const resolve = resolveAttachRef.current;
    resolveAttachRef.current = null;
    resolve?.();
  }, []);

  const runPicker = useCallback(
    (source: "image" | "document") => {
      setChooserOpen(false);
      if (!files) {
        finishAttach();
        return;
      }
      setPickFailed(false);
      const pick =
        source === "image" ? files.pickImage() : files.pickDocument();
      pick
        .then(
          (result) => {
            if (result.status === "picked") void uploadAndSend(result.file);
          },
          () => setPickFailed(true),
        )
        .finally(finishAttach);
    },
    [files, uploadAndSend, finishAttach],
  );

  const cancelChooser = useCallback(() => {
    setChooserOpen(false);
    finishAttach();
  }, [finishAttach]);

  const attach = useCallback(() => {
    if (!files) return;
    setPickFailed(false);
    setChooserOpen(true);
    return new Promise<void>((resolve) => {
      resolveAttachRef.current = resolve;
    });
  }, [files]);

  return {
    attach: enabled && files ? attach : undefined,
    chooserOpen,
    pickImage: () => runPicker("image"),
    pickDocument: () => runPicker("document"),
    cancelChooser,
    uploading,
    error: error ?? (pickFailed ? strings.UPLOAD_FAILED : null),
    retry: enabled && files ? retry : undefined,
    dismiss: () => {
      setPickFailed(false);
      dismiss();
    },
  };
}

function AttachmentSourceModal({
  visible,
  onPhoto,
  onDocument,
  onCancel,
}: {
  visible: boolean;
  onPhoto: () => void;
  onDocument: () => void;
  onCancel: () => void;
}) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  if (!visible) return null;
  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="none"
      onRequestClose={onCancel}
    >
      <View
        testID="attach-source-sheet"
        accessibilityViewIsModal
        style={styles.sheetBackdrop}
      >
        <View style={styles.sheetCard}>
          <Text style={styles.sheetTitle}>{strings.ATTACH_CHOOSE}</Text>
          <Pressable
            testID="attach-photo"
            accessibilityRole="button"
            accessibilityLabel={strings.ATTACH_PHOTO}
            onPress={onPhoto}
            style={styles.sheetButton}
          >
            <Text style={styles.sheetButtonText}>{strings.ATTACH_PHOTO}</Text>
          </Pressable>
          <Pressable
            testID="attach-document"
            accessibilityRole="button"
            accessibilityLabel={strings.ATTACH_DOCUMENT}
            onPress={onDocument}
            style={styles.sheetButton}
          >
            <Text style={styles.sheetButtonText}>
              {strings.ATTACH_DOCUMENT}
            </Text>
          </Pressable>
          <Pressable
            testID="attach-cancel"
            accessibilityRole="button"
            accessibilityLabel={strings.CANCEL}
            onPress={onCancel}
            style={styles.sheetCancel}
          >
            <Text style={styles.sheetCancelText}>{strings.CANCEL}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** Who is typing, why an upload failed, and the composer. */
function Footer({
  props,
  Input,
  send,
}: {
  props: ChatFragmentProps;
  Input: ChatModule["Input"];
  send: (params: SendMessageParams) => void;
}) {
  const channelId = props.channel.id;
  const { currentUserId, connectionState } = useKithwireChatContext();
  const typing = useTypingIndicator(channelId);
  const attachment = useAttach(channelId, props.attachments ?? true);
  const { startTyping, stopTyping } = typing;
  const onTypingChange = useCallback(
    (isTyping: boolean) => (isTyping ? startTyping() : stopTyping()),
    [startTyping, stopTyping],
  );
  return (
    <>
      <TypingIndicator
        userIds={typing.typingUserIds.filter((id) => id !== currentUserId)}
      />
      {attachment.error && (
        <UploadErrorNotice
          error={attachment.error}
          onRetry={
            props.readOnly || connectionState === "unauthorized"
              ? undefined
              : attachment.retry
          }
          onDismiss={attachment.dismiss}
        />
      )}
      {!props.readOnly && (
        <Input
          onSend={send}
          onTypingChange={onTypingChange}
          onAttach={attachment.attach}
          uploading={attachment.uploading}
          disabled={connectionState === "unauthorized"}
        />
      )}
      <AttachmentSourceModal
        visible={attachment.chooserOpen}
        onPhoto={attachment.pickImage}
        onDocument={attachment.pickDocument}
        onCancel={attachment.cancelChooser}
      />
    </>
  );
}

// Presence updates only need to render the header, not the whole message list.
function ChannelHeader({
  Header,
  props,
}: {
  Header: ChatModule["Header"];
  props: ChatFragmentProps;
}) {
  const presence = usePresence();
  return (
    <Header
      channel={props.channel}
      presence={presence}
      onPressLeft={props.onPressHeaderLeft}
      onPressRight={props.onPressHeaderRight}
    />
  );
}

function Conversation({
  props,
  modules,
}: {
  props: ChatFragmentProps;
  modules: ChatModule;
}) {
  const { channel } = props;
  const { Header, MessageList, Input } = modules;
  const { currentUserId, connectionState } = useKithwireChatContext();
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const view = useMessages(channel.id);
  const { receipts } = useReadReceipts(channel.id);
  const onViewable = useReadWhileActive(
    channel.id,
    props.markAsRead ?? true,
    props.focused ?? true,
  );
  const { onSendFailed: userOnSendFailed, onMessageSent: userOnMessageSent } =
    props;
  const onSendFailed = useCallback(
    (err: Error) => {
      announceForAccessibility(strings.MESSAGE_FAILED);
      userOnSendFailed?.(err);
    },
    [userOnSendFailed, strings.MESSAGE_FAILED],
  );
  const onMessageSent = useCallback(
    (
      message: Parameters<NonNullable<ChatFragmentProps["onMessageSent"]>>[0],
    ) => {
      announceForAccessibility(strings.MESSAGE_SENT);
      userOnMessageSent?.(message);
    },
    [userOnMessageSent, strings.MESSAGE_SENT],
  );
  const sender = useChannelSender(view, {
    ...props,
    onSendFailed,
    onMessageSent,
  });
  const agentIds = useMemo(() => agentIdsOf(channel), [channel]);
  const avoidKeyboard = props.avoidKeyboard ?? true;
  const useSafeArea = props.useSafeArea ?? true;
  const body = (
    <>
      <ConnectionStatusBanner state={connectionState} />
      <ChannelHeader Header={Header} props={props} />
      <MessageList
        messages={view.messages}
        loading={view.loading}
        error={view.status === "error" ? view.error : null}
        onRetry={view.reload}
        onLoadMore={view.loadMore}
        renderMessage={props.renderMessage}
        enableMessageGrouping={props.enableMessageGrouping ?? true}
        currentUserId={currentUserId}
        agentIds={agentIds}
        readUpTo={readByOthersUpTo(receipts, currentUserId)}
        onResend={sender.resend}
        hasMore={view.hasMore}
        onViewableMessagesChange={onViewable}
      />
      <Footer props={props} Input={Input} send={sender.send} />
    </>
  );
  const content = avoidKeyboard ? (
    <KeyboardAvoidingView
      testID="chat-fragment"
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      style={styles.fragment}
    >
      {body}
    </KeyboardAvoidingView>
  ) : (
    <View testID="chat-fragment" style={styles.fragment}>
      {body}
    </View>
  );
  return useSafeArea ? (
    <SafeAreaView style={styles.safeArea}>{content}</SafeAreaView>
  ) : (
    content
  );
}

/**
 * A connected conversation for one channel: header, history, live messages
 * and Streams, who is typing, read receipts, uploads and the connection
 * banner. `overrides` replaces the header, the message list or the input;
 * each still receives everything the built-in one is wired to.
 */
export function createChatFragment(overrides?: Partial<ChatModule>) {
  const modules: ChatModule = {
    Header: overrides?.Header ?? DefaultChatHeader,
    MessageList: overrides?.MessageList ?? DefaultMessageList,
    Input: overrides?.Input ?? DefaultChatInput,
  };
  function ChatFragment(props: ChatFragmentProps) {
    // Another user, client or channel starts afresh: draft, picker, sends.
    const scope = useChannelScope(props.channel.id);
    return <Conversation key={scope} props={props} modules={modules} />;
  }
  ChatFragment.displayName = "ChatFragment";
  return ChatFragment;
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: theme.palette.background },
    fragment: { flex: 1, backgroundColor: theme.palette.background },
    sheetBackdrop: {
      flex: 1,
      justifyContent: "flex-end",
      backgroundColor: theme.palette.background,
      padding: theme.spacing?.lg ?? 16,
    },
    sheetCard: {
      backgroundColor: theme.palette.surface,
      borderRadius: theme.radius?.card ?? 24,
      padding: theme.spacing?.lg ?? 16,
      gap: theme.spacing?.sm ?? 8,
      borderWidth: 1,
      borderColor: theme.palette.border,
    },
    sheetTitle: {
      fontSize: theme.typography.fontSize.title,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.text,
      marginBottom: theme.spacing?.xs ?? 4,
    },
    sheetButton: {
      minHeight: 48,
      justifyContent: "center",
      paddingHorizontal: theme.spacing?.md ?? 12,
      borderRadius: theme.radius?.control ?? 12,
      backgroundColor: theme.palette.bubbleIncoming,
    },
    sheetButtonText: {
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "500",
      color: theme.palette.text,
    },
    sheetCancel: {
      minHeight: 48,
      justifyContent: "center",
      alignItems: "center",
      paddingHorizontal: theme.spacing?.md ?? 12,
      borderRadius: theme.radius?.control ?? 12,
    },
    sheetCancelText: {
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.primary,
    },
  }),
);
