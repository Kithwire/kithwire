package io.github.kithwire.uikit

import android.widget.ProgressBar
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.dimensionResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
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
import io.github.kithwire.chat.formatUnreadTotalBadge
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
    val unreadState by store.unreadState.collectAsState()
    val connectionState by store.client.connectionState.collectAsState()
    val listState = rememberLazyListState()
    val latestState by rememberUpdatedState(state)

    val backgroundColor = Color(context.kithwireColor(R.attr.kithwire_background))
    val surfaceColor = Color(context.kithwireColor(R.attr.kithwire_surface))
    val textColor = Color(context.kithwireColor(R.attr.kithwire_text))
    val mutedTextColor = Color(context.kithwireColor(R.attr.kithwire_textMuted))
    val borderColor = Color(context.kithwireColor(R.attr.kithwire_border))
    val controlBorderColor = Color(context.kithwireColor(R.attr.kithwire_controlBorder))
    val primaryColor = Color(context.kithwireColor(R.attr.kithwire_primary))
    val selectedBgColor = Color(context.kithwireColor(R.attr.kithwire_bubbleIncoming))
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

    val unauthorized =
        connectionState == ConnectionState.unauthorized ||
            (state.error as? KithwireException)?.code == 4001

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
                        .background(surfaceColor)
                        .padding(start = spaceLg, end = spaceMd, top = spaceMd, bottom = spaceMd),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    text = stringResource(R.string.kithwire_channels),
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style =
                        TextStyle(color = textColor, fontSize = 18.sp, fontWeight = FontWeight.Bold),
                )

                val totalBadge =
                    formatUnreadTotalBadge(unreadState.unreadMessages, unreadState.capped)
                if (totalBadge != null) {
                    val unreadA11y =
                        channelUnreadTotalContentDescription(
                            context = context,
                            unreadMessages = unreadState.unreadMessages,
                            capped = unreadState.capped,
                        )
                    Box(
                        modifier =
                            Modifier.padding(end = spaceSm)
                                .defaultMinSize(minWidth = 22.dp, minHeight = 22.dp)
                                .clip(RoundedCornerShape(pillRadius))
                                .background(badgeBgColor)
                                .padding(horizontal = 6.dp, vertical = 2.dp)
                                .semantics { contentDescription = unreadA11y },
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            text = totalBadge,
                            style =
                                TextStyle(
                                    color = badgeFgColor,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                        )
                    }
                }

                val refreshLabel = stringResource(R.string.kithwire_refresh)
                Box(
                    modifier =
                        Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .clip(RoundedCornerShape(controlRadius))
                            .background(selectedBgColor)
                            .border(1.dp, controlBorderColor, RoundedCornerShape(controlRadius))
                            .clickable(role = Role.Button) { store.requestRefresh() }
                            .padding(horizontal = spaceMd),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(
                        text = refreshLabel,
                        style =
                            TextStyle(
                                color = primaryColor,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                            ),
                    )
                }
            }

            Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(borderColor))
        }

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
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

                state.loading && state.channels.isEmpty() -> {
                    val loadingA11y = stringResource(R.string.kithwire_loading)
                    Box(
                        modifier =
                            Modifier.fillMaxSize().semantics { contentDescription = loadingA11y },
                        contentAlignment = Alignment.Center,
                    ) {
                        AndroidView(factory = { ProgressBar(it) }, modifier = Modifier.size(32.dp))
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
                        modifier = Modifier.fillMaxSize().padding(spaceXl),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        BasicText(
                            text = message,
                            style = TextStyle(color = errorColor, fontSize = 14.sp),
                        )
                        Spacer(modifier = Modifier.height(spaceMd))
                        Box(
                            modifier =
                                Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    .clip(RoundedCornerShape(controlRadius))
                                    .background(selectedBgColor)
                                    .border(
                                        1.dp,
                                        controlBorderColor,
                                        RoundedCornerShape(controlRadius),
                                    )
                                    .clickable(role = Role.Button) { store.requestRetry() }
                                    .padding(horizontal = spaceLg),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(
                                text = stringResource(R.string.kithwire_retry),
                                style =
                                    TextStyle(
                                        color = primaryColor,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                    ),
                            )
                        }
                    }
                }

                state.channels.isEmpty() -> {
                    Box(
                        modifier = Modifier.fillMaxSize().padding(spaceXl),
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

                                Column(
                                    modifier =
                                        Modifier.fillMaxWidth()
                                            .background(
                                                if (isSelected) selectedBgColor else backgroundColor
                                            )
                                            .semantics(mergeDescendants = true) {
                                                contentDescription = rowDescription
                                                selected = isSelected
                                            }
                                            .clickable(role = Role.Button) {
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
                                                    .background(badgeBgColor),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            BasicText(
                                                text = initials,
                                                style =
                                                    TextStyle(
                                                        color = badgeFgColor,
                                                        fontSize = 16.sp,
                                                        fontWeight = FontWeight.Bold,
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
                                                            fontWeight = FontWeight.Bold,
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
                                                            color = mutedTextColor,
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
                                                                    fontWeight = FontWeight.Bold,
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
                                        AndroidView(
                                            factory = { ProgressBar(it) },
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
                                    style = TextStyle(color = errorColor, fontSize = 13.sp),
                                )
                                Spacer(modifier = Modifier.width(spaceSm))
                                Box(
                                    modifier =
                                        Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                            .clip(RoundedCornerShape(controlRadius))
                                            .background(selectedBgColor)
                                            .border(
                                                1.dp,
                                                controlBorderColor,
                                                RoundedCornerShape(controlRadius),
                                            )
                                            .clickable(role = Role.Button) { store.requestRetry() }
                                            .padding(horizontal = spaceMd),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    BasicText(
                                        text = stringResource(R.string.kithwire_retry),
                                        style =
                                            TextStyle(
                                                color = primaryColor,
                                                fontSize = 14.sp,
                                                fontWeight = FontWeight.Medium,
                                            ),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
