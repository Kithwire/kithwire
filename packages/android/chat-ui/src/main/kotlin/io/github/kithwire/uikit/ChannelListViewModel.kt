package io.github.kithwire.uikit

import androidx.lifecycle.ViewModel
import io.github.kithwire.chat.ChannelListState
import io.github.kithwire.chat.ChannelListStoreOptions
import io.github.kithwire.chat.KithwireChannelListStore
import io.github.kithwire.chat.KithwireChatClient
import io.github.kithwire.chat.UnreadSummaryState
import kotlinx.coroutines.flow.StateFlow

open class ChannelListViewModel(
    val client: KithwireChatClient,
    options: ChannelListStoreOptions = ChannelListStoreOptions(),
) : ViewModel() {
    val store = KithwireChannelListStore(client, options)
    val state: StateFlow<ChannelListState> = store.state
    val unreadState: StateFlow<UnreadSummaryState> = store.unreadState

    fun refresh() {
        store.requestRefresh()
    }

    fun loadMore() {
        store.requestLoadMore()
    }

    fun retry() {
        store.requestRetry()
    }

    override fun onCleared() {
        store.close()
        super.onCleared()
    }
}
