package io.github.kithwire.uikit

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.os.bundleOf
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import io.github.kithwire.chat.ChannelListStoreOptions
import io.github.kithwire.chat.ChannelSummary
import io.github.kithwire.chat.ConnectionState
import io.github.kithwire.chat.KithwireException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

open class KithwireChannelListFragment : Fragment() {
    var onSelectChannel: ((ChannelSummary) -> Unit)? = null

    var selectedChannelId: String? = null
        set(value) {
            field = value
            if (::adapter.isInitialized) {
                adapter.selectedChannelId = value
            }
        }

    private lateinit var model: ChannelListViewModel
    private lateinit var adapter: ChannelListAdapter

    private var recyclerView: RecyclerView? = null
    private var swipeRefreshView: SwipeRefreshLayout? = null
    private var swipeRefreshJob: Job? = null
    private var refreshActionId: Int? = null
    private var scrollListener: RecyclerView.OnScrollListener? = null
    private var retryButtonView: Button? = null
    private var inlineRetryButtonView: Button? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (selectedChannelId == null) {
            selectedChannelId = savedInstanceState?.getString(STATE_SELECTED_CHANNEL_ID)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        selectedChannelId?.let { outState.putString(STATE_SELECTED_CHANNEL_ID, it) }
    }

    class Builder {
        private var status: String? = null
        private var type: String? = null
        private var limit: Int? = null
        private var showHeader: Boolean = true
        private var selectedChannelId: String? = null

        fun status(value: String?) = apply { status = value }

        fun type(value: String?) = apply { type = value }

        fun limit(value: Int?) = apply { limit = value }

        fun showHeader(value: Boolean) = apply { showHeader = value }

        fun selectedChannelId(value: String?) = apply { selectedChannelId = value }

        fun build() =
            KithwireChannelListFragment().apply {
                arguments =
                    Bundle().apply {
                        status?.let { putString(ARG_STATUS, it) }
                        type?.let { putString(ARG_TYPE, it) }
                        limit?.let { putInt(ARG_LIMIT, it) }
                        putBoolean(ARG_HEADER, showHeader)
                        this@Builder.selectedChannelId?.let {
                            putString(ARG_SELECTED_CHANNEL_ID, it)
                        }
                    }
            }
    }

    fun refresh() {
        if (::model.isInitialized) {
            model.refresh()
        }
    }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        state: Bundle?,
    ): View {
        val context = requireContext()
        val args = arguments
        val showHeader = args?.getBoolean(ARG_HEADER, true) ?: true
        if (selectedChannelId == null) {
            selectedChannelId = args?.getString(ARG_SELECTED_CHANNEL_ID)
        }
        val options =
            ChannelListStoreOptions(
                status = args?.getString(ARG_STATUS),
                type = args?.getString(ARG_TYPE),
                limit =
                    if (args != null && args.containsKey(ARG_LIMIT)) args.getInt(ARG_LIMIT)
                    else null,
            )

        model =
            ViewModelProvider(
                this,
                object : ViewModelProvider.Factory {
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        @Suppress("UNCHECKED_CAST")
                        return KithwireViewModelProviders.channelList(KithwireChat.client, options)
                            as T
                    }
                },
            )[ChannelListViewModel::class.java]

        val root = inflater.inflate(R.layout.kithwire_fragment_channel_list, container, false)
        val header = root.findViewById<LinearLayout>(R.id.kithwire_channel_list_header)
        val divider = root.findViewById<View>(R.id.kithwire_channel_list_divider)
        val swipeRefresh =
            root.findViewById<SwipeRefreshLayout>(R.id.kithwire_channel_list_swipe_refresh)
        val recycler = root.findViewById<RecyclerView>(R.id.kithwire_channel_list_recycler)
        val loadingView = root.findViewById<ProgressBar>(R.id.kithwire_channel_list_loading)
        val emptyView = root.findViewById<TextView>(R.id.kithwire_channel_list_empty)
        val errorContainer =
            root.findViewById<LinearLayout>(R.id.kithwire_channel_list_error_container)
        val errorText = root.findViewById<TextView>(R.id.kithwire_channel_list_error)
        val retryButton = root.findViewById<Button>(R.id.kithwire_channel_list_retry)
        val inlineErrorContainer =
            root.findViewById<LinearLayout>(R.id.kithwire_channel_list_inline_error_container)
        val inlineErrorText = root.findViewById<TextView>(R.id.kithwire_channel_list_inline_error)
        val inlineRetryButton = root.findViewById<Button>(R.id.kithwire_channel_list_inline_retry)
        val footerLoading =
            root.findViewById<LinearLayout>(R.id.kithwire_channel_list_footer_loading)

        recyclerView = recycler
        swipeRefreshView = swipeRefresh
        retryButtonView = retryButton
        inlineRetryButtonView = inlineRetryButton

        header.visibility = if (showHeader) View.VISIBLE else View.GONE
        divider.visibility = if (showHeader) View.VISIBLE else View.GONE

        ViewCompat.setAccessibilityLiveRegion(
            inlineErrorContainer,
            ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE,
        )

        fun isUnauthorized(): Boolean {
            val connState = model.client.connectionState.value
            val listState = model.state.value
            return connState == ConnectionState.unauthorized ||
                (listState.error as? KithwireException)?.code == 4001
        }

        fun syncRefreshAccessibilityAction(enabled: Boolean) {
            if (enabled) {
                if (refreshActionId == null) {
                    refreshActionId =
                        ViewCompat.addAccessibilityAction(
                            swipeRefresh,
                            context.getString(R.string.kithwire_refresh),
                        ) { _, _ ->
                            if (!isUnauthorized()) {
                                model.refresh()
                                true
                            } else {
                                false
                            }
                        }
                }
            } else {
                refreshActionId?.let { id ->
                    ViewCompat.removeAccessibilityAction(swipeRefresh, id)
                    refreshActionId = null
                }
            }
        }

        swipeRefresh.setColorSchemeColors(context.kithwireColor(R.attr.kithwire_primary))
        swipeRefresh.setProgressBackgroundColorSchemeColor(
            context.kithwireColor(R.attr.kithwire_surface)
        )
        swipeRefresh.setOnChildScrollUpCallback { _, _ ->
            recycler.visibility == View.VISIBLE && recycler.canScrollVertically(-1)
        }
        swipeRefresh.setOnRefreshListener {
            if (isUnauthorized()) {
                swipeRefresh.isRefreshing = false
                return@setOnRefreshListener
            }
            swipeRefreshJob?.cancel()
            swipeRefreshJob =
                viewLifecycleOwner.lifecycleScope.launch {
                    try {
                        model.store.refresh()
                    } finally {
                        if (swipeRefreshJob === coroutineContext[Job]) {
                            swipeRefreshJob = null
                        }
                        swipeRefresh.isRefreshing = false
                    }
                }
        }

        retryButton.stateListAnimator = null
        retryButton.background =
            context.kithwireControl(
                context.kithwireColor(R.attr.kithwire_bubbleIncoming),
                context.dimenDp(R.dimen.kithwire_radius_control),
            )
        retryButton.setOnClickListener { model.retry() }

        inlineRetryButton.stateListAnimator = null
        inlineRetryButton.background =
            context.kithwireControl(
                context.kithwireColor(R.attr.kithwire_bubbleIncoming),
                context.dimenDp(R.dimen.kithwire_radius_control),
            )
        inlineRetryButton.setOnClickListener { model.retry() }

        adapter = KithwireAdapterProviders.channelList(model.client.currentUserId)
        adapter.selectedChannelId = selectedChannelId
        adapter.onSelectChannel = { channel ->
            selectedChannelId = channel.id
            parentFragmentManager.setFragmentResult(
                REQUEST_KEY_CHANNEL_SELECTED,
                bundleOf(RESULT_CHANNEL_ID to channel.id),
            )
            onSelectChannel?.invoke(channel)
        }

        val layoutManager = LinearLayoutManager(context)
        recycler.layoutManager = layoutManager
        recycler.adapter = adapter
        val listener =
            object : RecyclerView.OnScrollListener() {
                override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
                    val lastVisible = layoutManager.findLastVisibleItemPosition()
                    val total = adapter.itemCount
                    val snapshot = model.state.value
                    if (
                        total > 0 &&
                            lastVisible >= total - 3 &&
                            snapshot.hasMore &&
                            !snapshot.loadingMore &&
                            !snapshot.loading &&
                            snapshot.error == null
                    ) {
                        model.loadMore()
                    }
                }
            }
        scrollListener = listener
        recycler.addOnScrollListener(listener)

        val baseHeaderTop = header.paddingTop
        val baseListBottom = recycler.paddingBottom
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, if (showHeader) 0 else bars.top, bars.right, 0)
            if (showHeader) {
                header.setPadding(
                    header.paddingLeft,
                    baseHeaderTop + bars.top,
                    header.paddingRight,
                    header.paddingBottom,
                )
            }
            recycler.setPadding(
                recycler.paddingLeft,
                recycler.paddingTop,
                recycler.paddingRight,
                baseListBottom + bars.bottom,
            )
            insets
        }

        fun render() {
            val listState = model.state.value
            val connState = model.client.connectionState.value
            val unauthorized = isUnauthorized()
            val initialLoading = !unauthorized && listState.loading && listState.channels.isEmpty()

            adapter.currentUserId = model.client.currentUserId
            adapter.submitList(if (unauthorized) emptyList() else listState.channels)
            swipeRefresh.visibility = View.VISIBLE
            if (unauthorized) {
                swipeRefreshJob?.cancel()
                swipeRefreshJob = null
            }
            swipeRefresh.isRefreshing =
                !unauthorized &&
                    ((swipeRefreshJob?.isActive == true) ||
                        (listState.loading && listState.channels.isNotEmpty()))
            swipeRefresh.isEnabled = !unauthorized && !initialLoading
            syncRefreshAccessibilityAction(!unauthorized)

            when {
                unauthorized -> {
                    recycler.visibility = View.GONE
                    loadingView.visibility = View.GONE
                    errorContainer.visibility = View.GONE
                    inlineErrorContainer.visibility = View.GONE
                    emptyView.visibility = View.VISIBLE
                    emptyView.setText(R.string.kithwire_session_ended)
                    footerLoading.visibility = View.GONE
                }
                initialLoading -> {
                    recycler.visibility = View.GONE
                    loadingView.visibility = View.VISIBLE
                    emptyView.visibility = View.GONE
                    errorContainer.visibility = View.GONE
                    inlineErrorContainer.visibility = View.GONE
                    footerLoading.visibility = View.GONE
                }
                listState.error != null && listState.channels.isEmpty() -> {
                    recycler.visibility = View.GONE
                    loadingView.visibility = View.GONE
                    emptyView.visibility = View.GONE
                    errorContainer.visibility = View.VISIBLE
                    inlineErrorContainer.visibility = View.GONE
                    errorText.text =
                        channelListErrorText(
                            context,
                            listState.error,
                            connState == ConnectionState.connected,
                        )
                    footerLoading.visibility = View.GONE
                }
                listState.channels.isEmpty() -> {
                    recycler.visibility = View.GONE
                    loadingView.visibility = View.GONE
                    errorContainer.visibility = View.GONE
                    inlineErrorContainer.visibility = View.GONE
                    emptyView.visibility = View.VISIBLE
                    emptyView.setText(R.string.kithwire_no_channels)
                    footerLoading.visibility = View.GONE
                }
                else -> {
                    recycler.visibility = View.VISIBLE
                    loadingView.visibility = View.GONE
                    emptyView.visibility = View.GONE
                    errorContainer.visibility = View.GONE
                    if (listState.error != null) {
                        inlineErrorText.text =
                            channelListErrorText(
                                context,
                                listState.error,
                                connState == ConnectionState.connected,
                            )
                        inlineErrorContainer.visibility = View.VISIBLE
                    } else {
                        inlineErrorContainer.visibility = View.GONE
                    }
                    footerLoading.visibility =
                        if (listState.loadingMore) View.VISIBLE else View.GONE
                }
            }
        }

        root.post {
            if (view != null) {
                viewLifecycleOwner.lifecycleScope.launch {
                    viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                        launch { model.state.collect { render() } }
                        launch { model.client.connectionState.collect { render() } }
                    }
                }
            }
        }

        return root
    }

    override fun onDestroyView() {
        scrollListener?.let { recyclerView?.removeOnScrollListener(it) }
        scrollListener = null
        recyclerView?.adapter = null
        recyclerView = null
        swipeRefreshJob?.cancel()
        swipeRefreshJob = null
        refreshActionId?.let { id ->
            swipeRefreshView?.let { ViewCompat.removeAccessibilityAction(it, id) }
        }
        refreshActionId = null
        swipeRefreshView?.setOnChildScrollUpCallback(null)
        swipeRefreshView?.setOnRefreshListener(null)
        swipeRefreshView = null
        retryButtonView?.setOnClickListener(null)
        retryButtonView = null
        inlineRetryButtonView?.setOnClickListener(null)
        inlineRetryButtonView = null
        view?.let { ViewCompat.setOnApplyWindowInsetsListener(it, null) }
        if (::adapter.isInitialized) {
            adapter.onSelectChannel = {}
        }
        super.onDestroyView()
    }

    companion object {
        const val REQUEST_KEY_CHANNEL_SELECTED = "kithwire.channelList.channelSelected"
        const val RESULT_CHANNEL_ID = "channel_id"

        private const val ARG_STATUS = "kithwire.channelList.status"
        private const val ARG_TYPE = "kithwire.channelList.type"
        private const val ARG_LIMIT = "kithwire.channelList.limit"
        private const val ARG_HEADER = "kithwire.channelList.header"
        private const val ARG_SELECTED_CHANNEL_ID = "kithwire.channelList.selectedChannelId"
        private const val STATE_SELECTED_CHANNEL_ID = "kithwire.channelList.state.selectedChannelId"
    }
}
