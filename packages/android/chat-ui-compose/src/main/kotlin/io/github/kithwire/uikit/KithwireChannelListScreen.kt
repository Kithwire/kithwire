package io.github.kithwire.uikit

import android.content.res.ColorStateList
import android.widget.ProgressBar
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.dimensionResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import io.github.kithwire.chat.ChannelListStoreOptions
import io.github.kithwire.chat.ChannelSummary
import io.github.kithwire.chat.ConnectionState
import io.github.kithwire.chat.KithwireChannelListStore
import io.github.kithwire.chat.KithwireChatClient
import io.github.kithwire.chat.KithwireException
import io.github.kithwire.chat.formatChannelUnreadBadge
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Convenience overload that creates, remembers, and closes a [KithwireChannelListStore] bound to
 * [client] and [options].
 */
@Composable
fun KithwireChannelListScreen(
    client: KithwireChatClient = KithwireChat.client,
    options: ChannelListStoreOptions = ChannelListStoreOptions(),
    selectedChannelId: String? = null,
    onSelectChannel: (ChannelSummary) -> Unit,
    modifier: Modifier = Modifier,
    showHeader: Boolean = true,
) {
    val store = remember(client, options) { KithwireChannelListStore(client, options) }
    DisposableEffect(store) { onDispose { store.close() } }
    KithwireChannelListScreen(
        store = store,
        selectedChannelId = selectedChannelId,
        onSelectChannel = onSelectChannel,
        modifier = modifier,
        showHeader = showHeader,
    )
}

/**
 * End-user channel list screen backed by [KithwireChannelListStore], styled exclusively with
 * Kithwire Standard theme tokens (`R.attr.kithwire_*` and `R.dimen.kithwire_*`).
 */
@Composable
fun KithwireChannelListScreen(
    store: KithwireChannelListStore,
    selectedChannelId: String? = null,
    onSelectChannel: (ChannelSummary) -> Unit,
    modifier: Modifier = Modifier,
    showHeader: Boolean = true,
) {
    val context = LocalContext.current
    val state by store.state.collectAsState()
    val connectionState by store.client.connectionState.collectAsState()
    val listState = rememberLazyListState()
    val latestState by rememberUpdatedState(state)

    val primaryColorInt = context.kithwireColor(R.attr.kithwire_primary)
    val backgroundColor = Color(context.kithwireColor(R.attr.kithwire_background))
    val surfaceColor = Color(context.kithwireColor(R.attr.kithwire_surface))
    val textColor = Color(context.kithwireColor(R.attr.kithwire_text))
    val mutedTextColor = Color(context.kithwireColor(R.attr.kithwire_textMuted))
    val borderColor = Color(context.kithwireColor(R.attr.kithwire_border))
    val controlBorderColor = Color(context.kithwireColor(R.attr.kithwire_controlBorder))
    val focusColor = Color(context.kithwireColor(R.attr.kithwire_focus))
    val primaryColor = Color(primaryColorInt)
    val incomingBgColor = Color(context.kithwireColor(R.attr.kithwire_bubbleIncoming))
    val badgeBgColor = Color(context.kithwireColor(R.attr.kithwire_bubbleOutgoing))
    val badgeFgColor = Color(context.kithwireColor(R.attr.kithwire_bubbleOutgoingText))
    val errorColor = Color(context.kithwireColor(R.attr.kithwire_error))

    val spaceXs = dimensionResource(R.dimen.kithwire_space_xs)
    val spaceSm = dimensionResource(R.dimen.kithwire_space_sm)
    val spaceMd = dimensionResource(R.dimen.kithwire_space_md)
    val spaceLg = dimensionResource(R.dimen.kithwire_space_lg)
    val spaceXl = dimensionResource(R.dimen.kithwire_space_xl)
    val controlRadius = dimensionResource(R.dimen.kithwire_radius_control)
    val pillRadius = dimensionResource(R.dimen.kithwire_radius_pill)

    val refreshLabel = stringResource(R.string.kithwire_refresh)

    val unauthorized =
        connectionState == ConnectionState.unauthorized ||
            (state.error as? KithwireException)?.code == 4001
    val initialLoading = !unauthorized && state.loading && state.channels.isEmpty()
    val pullRefreshEnabled = !unauthorized && !initialLoading
    val isRefreshingList = !unauthorized && state.loading && state.channels.isNotEmpty()

    LaunchedEffect(store, listState) {
        snapshotFlow {
                val layout = listState.layoutInfo
                val lastVisible = layout.visibleItemsInfo.lastOrNull()?.index ?: -1
                val total = layout.totalItemsCount
                val nearEnd = total > 0 && lastVisible >= total - 3
                val current = latestState
                nearEnd &&
                    current.hasMore &&
                    !current.loadingMore &&
                    !current.loading &&
                    current.error == null
            }
            .distinctUntilChanged()
            .collect { shouldLoadMore ->
                if (shouldLoadMore) {
                    store.requestLoadMore()
                }
            }
    }

    Column(modifier = modifier.fillMaxSize().background(backgroundColor)) {
        if (showHeader) {
            Row(
                modifier =
                    Modifier.fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .background(surfaceColor)
                        .padding(horizontal = spaceLg, vertical = spaceMd),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    text = stringResource(R.string.kithwire_channels),
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style =
                        TextStyle(
                            color = textColor,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.SemiBold,
                        ),
                )
            }

            Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(borderColor))
        }

        PullToRefreshContainer(
            enabled = pullRefreshEnabled,
            refreshing = isRefreshingList,
            onRefresh = { store.requestRefresh() },
            primaryColorInt = primaryColorInt,
            surfaceColor = surfaceColor,
            borderColor = borderColor,
            modifier =
                Modifier.weight(1f).fillMaxWidth().semantics {
                    if (!unauthorized) {
                        customActions =
                            listOf(
                                CustomAccessibilityAction(refreshLabel) {
                                    store.requestRefresh()
                                    true
                                }
                            )
                    }
                },
        ) {
            when {
                unauthorized -> {
                    Box(
                        modifier = Modifier.fillMaxSize().padding(spaceXl),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            text = stringResource(R.string.kithwire_session_ended),
                            style = TextStyle(color = mutedTextColor, fontSize = 16.sp),
                        )
                    }
                }

                initialLoading -> {
                    val loadingA11y = stringResource(R.string.kithwire_loading)
                    Box(
                        modifier =
                            Modifier.fillMaxSize().semantics { contentDescription = loadingA11y },
                        contentAlignment = Alignment.Center,
                    ) {
                        TintedProgressBar(
                            primaryColorInt = primaryColorInt,
                            modifier = Modifier.size(32.dp),
                        )
                    }
                }

                state.error != null && state.channels.isEmpty() -> {
                    val message =
                        channelListErrorText(
                            context = context,
                            error = state.error,
                            connected = connectionState == ConnectionState.connected,
                        )
                    Column(
                        modifier =
                            Modifier.fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(spaceXl),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        BasicText(
                            text = message,
                            style = TextStyle(color = errorColor, fontSize = 14.sp),
                        )
                        Spacer(modifier = Modifier.height(spaceMd))
                        KithwireRetryButton(
                            label = stringResource(R.string.kithwire_retry),
                            backgroundColor = incomingBgColor,
                            borderColor = controlBorderColor,
                            focusColor = focusColor,
                            textColor = primaryColor,
                            cornerRadius = controlRadius,
                            horizontalPadding = spaceLg,
                            onClick = { store.requestRetry() },
                        )
                    }
                }

                state.channels.isEmpty() -> {
                    Box(
                        modifier =
                            Modifier.fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(spaceXl),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            text = stringResource(R.string.kithwire_no_channels),
                            style = TextStyle(color = mutedTextColor, fontSize = 16.sp),
                        )
                    }
                }

                else -> {
                    val currentUserId = store.client.currentUserId
                    val fallbackTitle = stringResource(R.string.kithwire_conversation)
                    Column(modifier = Modifier.fillMaxSize()) {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                        ) {
                            items(items = state.channels, key = { it.id }) { channel ->
                                val isSelected = channel.id == selectedChannelId
                                val isDirectAgent = isDirectAgentChannel(channel, currentUserId)
                                val hasUnread = channel.unreadCount > 0 || channel.unreadCountCapped
                                val title =
                                    channelDisplayTitle(channel, currentUserId, fallbackTitle)
                                val initials = channelAvatarInitials(title)
                                val preview =
                                    channelLastMessagePreview(channel, context, currentUserId)
                                val timestamp =
                                    formatChannelTimestamp(channel.lastActivityAt, context)
                                val badge =
                                    formatChannelUnreadBadge(
                                        channel.unreadCount,
                                        channel.unreadCountCapped,
                                    )
                                val rowDescription =
                                    channelRowContentDescription(
                                        context = context,
                                        title = title,
                                        preview = preview,
                                        timestamp = timestamp,
                                        unreadCount = channel.unreadCount,
                                        unreadCapped = channel.unreadCountCapped,
                                    )
                                val rowInteractionSource =
                                    remember(channel.id) { MutableInteractionSource() }
                                val rowFocused by rowInteractionSource.collectIsFocusedAsState()
                                val avatarBgColor =
                                    if (isDirectAgent) textColor else incomingBgColor
                                val avatarFgColor =
                                    if (isDirectAgent) surfaceColor else primaryColor

                                Column(
                                    modifier =
                                        Modifier.fillMaxWidth()
                                            .background(
                                                if (isSelected) incomingBgColor else backgroundColor
                                            )
                                            .then(
                                                if (rowFocused) Modifier.border(2.dp, focusColor)
                                                else Modifier
                                            )
                                            .semantics(mergeDescendants = true) {
                                                contentDescription = rowDescription
                                                selected = isSelected
                                            }
                                            .clickable(
                                                interactionSource = rowInteractionSource,
                                                indication = LocalIndication.current,
                                                role = Role.Button,
                                            ) {
                                                onSelectChannel(channel)
                                            }
                                ) {
                                    Row(
                                        modifier =
                                            Modifier.fillMaxWidth()
                                                .heightIn(min = 72.dp)
                                                .padding(horizontal = spaceLg, vertical = spaceMd),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Box(
                                            modifier =
                                                Modifier.size(44.dp)
                                                    .clip(CircleShape)
                                                    .background(avatarBgColor),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            BasicText(
                                                text = initials,
                                                style =
                                                    TextStyle(
                                                        color = avatarFgColor,
                                                        fontSize = 16.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                    ),
                                            )
                                        }

                                        Spacer(modifier = Modifier.width(spaceMd))

                                        Column(modifier = Modifier.weight(1f)) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                BasicText(
                                                    text = title,
                                                    modifier = Modifier.weight(1f),
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    style =
                                                        TextStyle(
                                                            color = textColor,
                                                            fontSize = 16.sp,
                                                            fontWeight = FontWeight.SemiBold,
                                                        ),
                                                )
                                                if (timestamp.isNotEmpty()) {
                                                    Spacer(modifier = Modifier.width(spaceSm))
                                                    BasicText(
                                                        text = timestamp,
                                                        maxLines = 1,
                                                        style =
                                                            TextStyle(
                                                                color = mutedTextColor,
                                                                fontSize = 12.sp,
                                                            ),
                                                    )
                                                }
                                            }

                                            Spacer(modifier = Modifier.height(spaceXs))

                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                BasicText(
                                                    text = preview,
                                                    modifier = Modifier.weight(1f),
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    style =
                                                        TextStyle(
                                                            color =
                                                                if (hasUnread) textColor
                                                                else mutedTextColor,
                                                            fontSize = 14.sp,
                                                        ),
                                                )
                                                if (badge != null) {
                                                    Spacer(modifier = Modifier.width(spaceSm))
                                                    Box(
                                                        modifier =
                                                            Modifier.defaultMinSize(
                                                                    minWidth = 22.dp,
                                                                    minHeight = 22.dp,
                                                                )
                                                                .clip(
                                                                    RoundedCornerShape(pillRadius)
                                                                )
                                                                .background(badgeBgColor)
                                                                .padding(
                                                                    horizontal = 6.dp,
                                                                    vertical = 2.dp,
                                                                ),
                                                        contentAlignment = Alignment.Center,
                                                    ) {
                                                        BasicText(
                                                            text = badge,
                                                            style =
                                                                TextStyle(
                                                                    color = badgeFgColor,
                                                                    fontSize = 12.sp,
                                                                    fontWeight = FontWeight.SemiBold,
                                                                ),
                                                        )
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    Box(
                                        modifier =
                                            Modifier.fillMaxWidth()
                                                .padding(start = 72.dp)
                                                .height(1.dp)
                                                .background(borderColor)
                                    )
                                }
                            }

                            if (state.loadingMore) {
                                item(key = "kithwire_loading_more") {
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(spaceMd),
                                        horizontalArrangement = Arrangement.Center,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        TintedProgressBar(
                                            primaryColorInt = primaryColorInt,
                                            modifier = Modifier.size(20.dp),
                                        )
                                        Spacer(modifier = Modifier.width(spaceSm))
                                        BasicText(
                                            text = stringResource(R.string.kithwire_loading_more),
                                            style =
                                                TextStyle(color = mutedTextColor, fontSize = 12.sp),
                                        )
                                    }
                                }
                            }
                        }

                        if (state.error != null) {
                            val inlineMessage =
                                channelListErrorText(
                                    context = context,
                                    error = state.error,
                                    connected = connectionState == ConnectionState.connected,
                                )
                            Box(
                                modifier =
                                    Modifier.fillMaxWidth().height(1.dp).background(borderColor)
                            )
                            Row(
                                modifier =
                                    Modifier.fillMaxWidth()
                                        .background(surfaceColor)
                                        .padding(
                                            start = spaceLg,
                                            end = spaceMd,
                                            top = spaceSm,
                                            bottom = spaceSm,
                                        ),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                BasicText(
                                    text = inlineMessage,
                                    modifier = Modifier.weight(1f),
                                    style = TextStyle(color = errorColor, fontSize = 14.sp),
                                )
                                Spacer(modifier = Modifier.width(spaceSm))
                                KithwireRetryButton(
                                    label = stringResource(R.string.kithwire_retry),
                                    backgroundColor = incomingBgColor,
                                    borderColor = controlBorderColor,
                                    focusColor = focusColor,
                                    textColor = primaryColor,
                                    cornerRadius = controlRadius,
                                    horizontalPadding = spaceMd,
                                    onClick = { store.requestRetry() },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PullToRefreshContainer(
    enabled: Boolean,
    refreshing: Boolean,
    onRefresh: () -> Unit,
    primaryColorInt: Int,
    surfaceColor: Color,
    borderColor: Color,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val triggerPx = remember(density) { with(density) { 64.dp.toPx() } }
    val maxPullPx = remember(density) { with(density) { 96.dp.toPx() } }
    var pullOffsetPx by remember { mutableFloatStateOf(0f) }
    var touchActive by remember { mutableStateOf(false) }

    val latestEnabled by rememberUpdatedState(enabled)
    val latestRefreshing by rememberUpdatedState(refreshing)
    val latestOnRefresh by rememberUpdatedState(onRefresh)

    LaunchedEffect(enabled, refreshing) {
        if (!enabled || refreshing) {
            pullOffsetPx = 0f
        }
    }

    val nestedScrollConnection =
        remember(triggerPx, maxPullPx) {
            object : NestedScrollConnection {
                override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                    if (!latestEnabled || latestRefreshing || !touchActive) return Offset.Zero
                    if (
                        source == NestedScrollSource.UserInput &&
                            available.y < 0f &&
                            pullOffsetPx > 0f
                    ) {
                        val next = (pullOffsetPx + available.y * 0.5f).coerceAtLeast(0f)
                        val consumedY = (next - pullOffsetPx) / 0.5f
                        pullOffsetPx = next
                        return Offset(0f, consumedY)
                    }
                    return Offset.Zero
                }

                override fun onPostScroll(
                    consumed: Offset,
                    available: Offset,
                    source: NestedScrollSource,
                ): Offset {
                    if (!latestEnabled || latestRefreshing || !touchActive) return Offset.Zero
                    if (source == NestedScrollSource.UserInput && available.y > 0f) {
                        val next = (pullOffsetPx + available.y * 0.5f).coerceIn(0f, maxPullPx)
                        val consumedY = (next - pullOffsetPx) / 0.5f
                        pullOffsetPx = next
                        return Offset(0f, consumedY)
                    }
                    return Offset.Zero
                }

                override suspend fun onPreFling(available: Velocity): Velocity {
                    if (!touchActive) {
                        pullOffsetPx = 0f
                    }
                    return Velocity.Zero
                }
            }
        }

    Box(
        modifier =
            modifier
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down =
                            awaitFirstDown(
                                requireUnconsumed = false,
                                pass = PointerEventPass.Initial,
                            )
                        if (down.type != PointerType.Touch) return@awaitEachGesture
                        touchActive = true
                        try {
                            var releasedCleanly = false
                            while (true) {
                                val initial = awaitPointerEvent(pass = PointerEventPass.Initial)
                                val cancelled =
                                    initial.changes.any {
                                        it.previousPressed && !it.pressed && it.isConsumed
                                    }
                                val event = awaitPointerEvent(pass = PointerEventPass.Final)
                                val anyTouchPressed =
                                    event.changes.any { it.type == PointerType.Touch && it.pressed }
                                if (!anyTouchPressed) {
                                    releasedCleanly =
                                        !cancelled && event.type == PointerEventType.Release
                                    break
                                }
                            }
                            val shouldRefresh =
                                releasedCleanly &&
                                    latestEnabled &&
                                    !latestRefreshing &&
                                    pullOffsetPx >= triggerPx
                            pullOffsetPx = 0f
                            touchActive = false
                            if (shouldRefresh) {
                                latestOnRefresh()
                            }
                        } catch (error: CancellationException) {
                            pullOffsetPx = 0f
                            touchActive = false
                            throw error
                        } finally {
                            touchActive = false
                        }
                    }
                }
                .nestedScroll(nestedScrollConnection)
    ) {
        content()

        if (enabled && (refreshing || pullOffsetPx > 0f)) {
            val indicatorOffsetPx =
                if (refreshing) with(density) { 12.dp.roundToPx() }
                else (pullOffsetPx * 0.5f).roundToInt()
            Box(
                modifier =
                    Modifier.align(Alignment.TopCenter)
                        .offset { IntOffset(0, indicatorOffsetPx) }
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(surfaceColor)
                        .border(1.dp, borderColor, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                TintedProgressBar(
                    primaryColorInt = primaryColorInt,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

@Composable
private fun KithwireRetryButton(
    label: String,
    backgroundColor: Color,
    borderColor: Color,
    focusColor: Color,
    textColor: Color,
    cornerRadius: Dp,
    horizontalPadding: Dp,
    onClick: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val focused by interactionSource.collectIsFocusedAsState()
    val shape = RoundedCornerShape(cornerRadius)
    Box(
        modifier =
            Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                .clip(shape)
                .background(backgroundColor)
                .border(
                    width = if (focused) 2.dp else 1.dp,
                    color = if (focused) focusColor else borderColor,
                    shape = shape,
                )
                .clickable(
                    interactionSource = interactionSource,
                    indication = LocalIndication.current,
                    role = Role.Button,
                    onClick = onClick,
                )
                .padding(horizontal = horizontalPadding),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = label,
            style = TextStyle(color = textColor, fontSize = 14.sp, fontWeight = FontWeight.Medium),
        )
    }
}

@Composable
private fun TintedProgressBar(primaryColorInt: Int, modifier: Modifier = Modifier) {
    AndroidView(
        factory = { ctx ->
            ProgressBar(ctx).apply {
                indeterminateTintList = ColorStateList.valueOf(primaryColorInt)
            }
        },
        update = { bar -> bar.indeterminateTintList = ColorStateList.valueOf(primaryColorInt) },
        modifier = modifier,
    )
}
