package io.github.kithwire.uikit

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.ChannelSummary
import io.github.kithwire.chat.formatChannelUnreadBadge

open class ChannelListViewHolder(itemView: View) : RecyclerView.ViewHolder(itemView) {
    val root: View = itemView.findViewById(R.id.kithwire_channel_item_root)
    val row: View = itemView.findViewById(R.id.kithwire_channel_item_row)
    val avatar: TextView = itemView.findViewById(R.id.kithwire_channel_avatar)
    val title: TextView = itemView.findViewById(R.id.kithwire_channel_title)
    val timestamp: TextView = itemView.findViewById(R.id.kithwire_channel_timestamp)
    val preview: TextView = itemView.findViewById(R.id.kithwire_channel_preview)
    val unreadBadge: TextView = itemView.findViewById(R.id.kithwire_channel_unread_badge)
}

private object ChannelSummaryDiffCallback : DiffUtil.ItemCallback<ChannelSummary>() {
    override fun areItemsTheSame(oldItem: ChannelSummary, newItem: ChannelSummary): Boolean =
        oldItem.id == newItem.id

    override fun areContentsTheSame(oldItem: ChannelSummary, newItem: ChannelSummary): Boolean =
        oldItem == newItem
}

open class ChannelListAdapter(var currentUserId: String = "") :
    ListAdapter<ChannelSummary, ChannelListViewHolder>(ChannelSummaryDiffCallback) {

    var selectedChannelId: String? = null
        set(value) {
            if (field == value) return
            val previous = field
            field = value
            currentList.forEachIndexed { index, item ->
                if (item.id == previous || item.id == value) {
                    notifyItemChanged(index)
                }
            }
        }

    var onSelectChannel: (ChannelSummary) -> Unit = {}

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ChannelListViewHolder {
        val view =
            LayoutInflater.from(parent.context)
                .inflate(R.layout.kithwire_item_channel, parent, false)
        return ChannelListViewHolder(view)
    }

    override fun onBindViewHolder(holder: ChannelListViewHolder, position: Int) {
        val channel = getItem(position)
        val context = holder.itemView.context
        val isSelected = channel.id == selectedChannelId

        val displayTitle =
            channelDisplayTitle(
                channel = channel,
                currentUserId = currentUserId,
                fallback = context.getString(R.string.kithwire_conversation),
            )
        val previewText = channelLastMessagePreview(channel, context, currentUserId)
        val timestampText = formatChannelTimestamp(channel.lastActivityAt, context)
        val badgeText = formatChannelUnreadBadge(channel.unreadCount, channel.unreadCountCapped)

        val isDirectAgent = isDirectAgentChannel(channel, currentUserId)
        val hasUnread = channel.unreadCount > 0 || channel.unreadCountCapped

        holder.avatar.text = channelAvatarInitials(displayTitle)
        holder.avatar.background =
            context.kithwireSurface(
                context.kithwireColor(
                    if (isDirectAgent) R.attr.kithwire_text else R.attr.kithwire_bubbleIncoming
                ),
                22,
            )
        holder.avatar.setTextColor(
            context.kithwireColor(
                if (isDirectAgent) R.attr.kithwire_surface else R.attr.kithwire_primary
            )
        )

        holder.title.text = displayTitle
        holder.timestamp.text = timestampText
        holder.timestamp.visibility = if (timestampText.isEmpty()) View.GONE else View.VISIBLE
        holder.preview.text = previewText
        holder.preview.setTextColor(
            context.kithwireColor(
                if (hasUnread) R.attr.kithwire_text else R.attr.kithwire_textMuted
            )
        )

        if (badgeText != null) {
            holder.unreadBadge.text = badgeText
            holder.unreadBadge.background =
                context.kithwireSurface(
                    context.kithwireColor(R.attr.kithwire_bubbleOutgoing),
                    context.dimenDp(R.dimen.kithwire_radius_pill),
                )
            holder.unreadBadge.visibility = View.VISIBLE
        } else {
            holder.unreadBadge.visibility = View.GONE
        }

        val rowFill =
            context.kithwireColor(
                if (isSelected) R.attr.kithwire_bubbleIncoming else R.attr.kithwire_background
            )
        holder.root.setBackgroundColor(rowFill)
        holder.row.background = context.kithwireControl(rowFill, radius = 0, stroke = null)
        holder.root.isSelected = isSelected
        holder.root.contentDescription =
            channelRowContentDescription(
                context = context,
                title = displayTitle,
                preview = previewText,
                timestamp = timestampText,
                unreadCount = channel.unreadCount,
                unreadCapped = channel.unreadCountCapped,
            )
        holder.root.setOnClickListener { onSelectChannel(channel) }
    }
}
