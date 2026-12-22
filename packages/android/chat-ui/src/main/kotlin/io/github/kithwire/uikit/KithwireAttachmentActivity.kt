package io.github.kithwire.uikit

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.util.Log
import android.util.TypedValue
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.AppCompatImageView
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.lifecycle.lifecycleScope
import io.github.kithwire.chat.await
import java.io.File
import java.net.URL
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Request

/** In-app image/PDF/video viewer; office documents can be opened or shared with another app. */
class KithwireAttachmentActivity : AppCompatActivity() {
    private lateinit var body: LinearLayout
    private var file: File? = null
    private var videoPlayer: VideoView? = null
    private var pdfDescriptor: ParcelFileDescriptor? = null
    private var pdfRenderer: PdfRenderer? = null
    private var loadJob: Job? = null
    private var pdfSessionJob: Job? = null
    private val pdfMutex = Mutex()
    private val pdfCleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate(state: Bundle?) {
        val hasKithwireTheme =
            theme.resolveAttribute(R.attr.kithwire_background, TypedValue(), true)
        if (!hasKithwireTheme) {
            setTheme(
                if (intent.getBooleanExtra("dark", false)) R.style.Theme_Kithwire_Dark
                else R.style.Theme_Kithwire_Light
            )
        }
        super.onCreate(state)
        val root =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(kithwireColor(R.attr.kithwire_background))
            }
        val toolbar =
            LinearLayout(this).apply {
                gravity = android.view.Gravity.CENTER_VERTICAL
                setPaddingRelative(
                    dimenPx(R.dimen.kithwire_space_md),
                    dimenPx(R.dimen.kithwire_space_sm),
                    dimenPx(R.dimen.kithwire_space_lg),
                    dimenPx(R.dimen.kithwire_space_sm),
                )
            }
        toolbar.addView(
            richButton(getString(R.string.kithwire_back)) { finish() }
                .withStartIcon(R.drawable.kithwire_back)
        )
        toolbar.addView(
            richLabel(intent.getStringExtra("name").orEmpty()).apply {
                setPaddingRelative(dimenPx(R.dimen.kithwire_space_md), 0, 0, 0)
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
            },
            LinearLayout.LayoutParams(0, -2, 1f),
        )
        root.addView(toolbar)
        val padH = dimenPx(R.dimen.kithwire_space_lg)
        body =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(
                    padH,
                    dimenPx(R.dimen.kithwire_space_sm),
                    padH,
                    dimenPx(R.dimen.kithwire_space_lg),
                )
            }
        val scroll = ScrollView(this).apply { addView(body) }
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        val baseToolbarTop = toolbar.paddingTop
        val baseScrollBottom = scroll.paddingBottom
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, 0, bars.right, 0)
            toolbar.setPadding(
                toolbar.paddingLeft,
                baseToolbarTop + bars.top,
                toolbar.paddingRight,
                toolbar.paddingBottom,
            )
            scroll.setPadding(
                scroll.paddingLeft,
                scroll.paddingTop,
                scroll.paddingRight,
                baseScrollBottom + bars.bottom,
            )
            insets
        }
        setContentView(root)
        load()
    }

    private suspend fun closePdfLocked() {
        val session = pdfSessionJob
        pdfSessionJob = null
        session?.cancelAndJoin()
        withContext(Dispatchers.IO) {
            pdfMutex.withLock {
                pdfRenderer?.let {
                    runCatching { it.close() }
                        .onFailure { err -> Log.w(TAG, "Failed to close PdfRenderer", err) }
                }
                pdfRenderer = null
                pdfDescriptor?.let {
                    runCatching { it.close() }
                        .onFailure { err -> Log.w(TAG, "Failed to close PDF descriptor", err) }
                }
                pdfDescriptor = null
            }
        }
    }

    private fun load() {
        loadJob?.cancel()
        body.removeAllViews()
        val mime = intent.getStringExtra("mime").orEmpty()
        val address = intent.getStringExtra("url").orEmpty()
        body.addSpaced(richLabel(getString(R.string.kithwire_loading), true))
        loadJob =
            lifecycleScope.launch {
                closePdfLocked()
                try {
                    val local =
                        file ?: withContext(Dispatchers.IO) { download(address) }.also { file = it }
                    body.removeAllViews()
                    if (mime.startsWith("video/")) {
                        val video =
                            VideoView(this@KithwireAttachmentActivity).also { videoPlayer = it }
                        body.addView(video, LinearLayout.LayoutParams(-1, dp(300)))
                        val controller = MediaController(this@KithwireAttachmentActivity)
                        controller.setAnchorView(video)
                        video.setMediaController(controller)
                        video.setOnPreparedListener { video.start() }
                        video.setOnErrorListener { _, _, _ ->
                            showError()
                            true
                        }
                        video.setVideoURI(Uri.fromFile(local))
                    } else if (mime.startsWith("image/")) {
                        val bitmap =
                            withContext(Dispatchers.IO) {
                                val bounds =
                                    android.graphics.BitmapFactory.Options().apply {
                                        inJustDecodeBounds = true
                                    }
                                android.graphics.BitmapFactory.decodeFile(local.path, bounds)
                                val options =
                                    android.graphics.BitmapFactory.Options().apply {
                                        inSampleSize = 1
                                        while (
                                            maxOf(bounds.outWidth, bounds.outHeight) /
                                                inSampleSize > 1600
                                        ) inSampleSize *= 2
                                    }
                                requireNotNull(
                                    android.graphics.BitmapFactory.decodeFile(local.path, options)
                                )
                            }
                        body.addSpaced(
                            ZoomableImageView(this@KithwireAttachmentActivity).apply {
                                adjustViewBounds = true
                                contentDescription = getString(R.string.kithwire_imagePreview)
                                setImageBitmap(bitmap)
                            }
                        )
                    } else if (mime == "application/pdf") {
                        val renderer =
                            withContext(Dispatchers.IO) {
                                pdfMutex.withLock {
                                    val pfd =
                                        ParcelFileDescriptor.open(
                                            local,
                                            ParcelFileDescriptor.MODE_READ_ONLY,
                                        )
                                    val created =
                                        try {
                                            PdfRenderer(pfd)
                                        } catch (e: Exception) {
                                            runCatching { pfd.close() }
                                            throw e
                                        }
                                    if (
                                        isDestroyed ||
                                            isFinishing ||
                                            !currentCoroutineContext().isActive
                                    ) {
                                        runCatching { created.close() }
                                        runCatching { pfd.close() }
                                        throw CancellationException("Activity closing")
                                    }
                                    pdfDescriptor = pfd
                                    pdfRenderer = created
                                    created
                                }
                            }
                        val session = SupervisorJob(coroutineContext[Job])
                        pdfSessionJob = session
                        val count = renderer.pageCount
                        body.addSpaced(
                            richLabel(
                                resources.getQuantityString(R.plurals.kithwire_pages, count, count),
                                true,
                            )
                        )
                        // Render each page on demand from the single open PdfRenderer.
                        val pages =
                            androidx.recyclerview.widget.RecyclerView(
                                this@KithwireAttachmentActivity
                            )
                        pages.isNestedScrollingEnabled = false
                        pages.layoutManager =
                            androidx.recyclerview.widget.LinearLayoutManager(
                                this@KithwireAttachmentActivity
                            )
                        pages.adapter = PdfPages(renderer, count, session)
                        body.addView(pages, LinearLayout.LayoutParams(-1, dp(460)))
                    } else {
                        body.addSpaced(
                            richLabel(getString(R.string.kithwire_externalDocument), true)
                        )
                        body.addSpaced(
                            richButton(getString(R.string.kithwire_openFile)) {
                                openExternal(local, mime)
                            }
                        )
                    }
                    body.addSpaced(
                        richButton(getString(R.string.kithwire_shareFile)) {
                            val uri =
                                FileProvider.getUriForFile(
                                    this@KithwireAttachmentActivity,
                                    "$packageName.kithwire.files",
                                    local,
                                )
                            startActivity(
                                Intent.createChooser(
                                    Intent(Intent.ACTION_SEND)
                                        .setType(mime)
                                        .putExtra(Intent.EXTRA_STREAM, uri)
                                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
                                    getString(R.string.kithwire_shareFile),
                                )
                            )
                        }
                    )
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    showError()
                }
            }
    }

    override fun onStop() {
        videoPlayer?.pause()
        super.onStop()
    }

    override fun onDestroy() {
        videoPlayer?.stopPlayback()
        loadJob?.cancel()
        val session = pdfSessionJob
        pdfSessionJob = null
        session?.cancel()
        pdfCleanupScope.launch {
            session?.join()
            closePdfLocked()
        }
        super.onDestroy()
    }

    private fun showError() {
        videoPlayer?.stopPlayback()
        videoPlayer = null
        lifecycleScope.launch { closePdfLocked() }
        body.removeAllViews()
        body.addSpaced(richLabel(getString(R.string.kithwire_previewUnavailable), true))
        body.addSpaced(
            richButton(getString(R.string.kithwire_retry)) { load() }
                .withStartIcon(R.drawable.kithwire_retry)
        )
    }

    private fun openExternal(local: File, mime: String) {
        try {
            val uri = FileProvider.getUriForFile(this, "$packageName.kithwire.files", local)
            startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, mime)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            )
        } catch (_: android.content.ActivityNotFoundException) {
            Toast.makeText(this, R.string.kithwire_noViewer, Toast.LENGTH_LONG).show()
        }
    }

    private suspend fun download(address: String): File {
        val url = URL(address)
        require(url.protocol in listOf("http", "https"))
        val directory = File(cacheDir, "kithwire-previews").apply { mkdirs() }
        // Remove stale previews while keeping recent shared files readable by recipient apps.
        directory
            .listFiles()
            ?.filter { it.lastModified() < System.currentTimeMillis() - 86400000 }
            ?.forEach { it.delete() }
        val extension =
            intent
                .getStringExtra("name")
                .orEmpty()
                .substringAfterLast('.', "bin")
                .filter { it.isLetterOrDigit() }
                .take(10)
        val key =
            java.security.MessageDigest.getInstance("SHA-256")
                .digest(
                    (KithwireChat.adapter.userId +
                            ":" +
                            (intent.getStringExtra("storageKey") ?: address))
                        .toByteArray()
                )
                .joinToString("") { "%02x".format(it) }
        val cached = File(directory, "$key.$extension")
        if (cached.exists()) return cached
        val output = File.createTempFile("preview-", ".$extension", directory)
        val response =
            KithwireChat.client.http.client.newCall(Request.Builder().url(address).build()).await()
        try {
            check(response.isSuccessful)
            requireNotNull(response.body).byteStream().use { input ->
                output.outputStream().use { stream ->
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val size = input.read(buffer)
                        if (size < 0) break
                        total += size
                        check(total <= 100 * 1024 * 1024)
                        stream.write(buffer, 0, size)
                    }
                }
            }
            check(output.renameTo(cached))
            return cached
        } catch (e: Exception) {
            output.delete()
            throw e
        } finally {
            response.close()
        }
    }

    private class ZoomableImageView(context: Context) : AppCompatImageView(context) {
        private val baseMatrix = Matrix()
        private val matrixState = Matrix()
        private val drawableRect = RectF()
        private val viewRect = RectF()
        private val mappedRect = RectF()
        private var currentScale = 1f
        private var lastX = 0f
        private var lastY = 0f

        private val scaleDetector =
            ScaleGestureDetector(
                context,
                object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
                    override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
                        if (scaleType != ScaleType.MATRIX) {
                            computeBaseMatrix()
                            matrixState.set(baseMatrix)
                            scaleType = ScaleType.MATRIX
                        }
                        return true
                    }

                    override fun onScale(detector: ScaleGestureDetector): Boolean {
                        val next = (currentScale * detector.scaleFactor).coerceIn(1f, 4f)
                        val factor = next / currentScale
                        currentScale = next
                        if (currentScale <= 1.01f) {
                            resetZoom()
                        } else {
                            matrixState.postScale(factor, factor, detector.focusX, detector.focusY)
                            clampMatrix()
                            imageMatrix = matrixState
                            updateZoomAccessibility()
                        }
                        return true
                    }
                },
            )

        private val gestureDetector =
            GestureDetector(
                context,
                object : GestureDetector.SimpleOnGestureListener() {
                    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                        performClick()
                        return true
                    }

                    override fun onDoubleTap(e: MotionEvent): Boolean {
                        toggleZoomAt(e.x, e.y)
                        return true
                    }
                },
            )

        init {
            scaleType = ScaleType.FIT_CENTER
            isClickable = true
            isFocusable = true
            updateZoomAccessibility()
            ViewCompat.replaceAccessibilityAction(
                this,
                AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK,
                context.getString(R.string.kithwire_imagePreview),
            ) { _, _ ->
                toggleZoomAt(width / 2f, height / 2f)
                true
            }
        }

        private fun computeBaseMatrix() {
            val d = drawable ?: return
            val vw = (width - paddingLeft - paddingRight).toFloat()
            val vh = (height - paddingTop - paddingBottom).toFloat()
            if (vw <= 0f || vh <= 0f || d.intrinsicWidth <= 0 || d.intrinsicHeight <= 0) return
            drawableRect.set(0f, 0f, d.intrinsicWidth.toFloat(), d.intrinsicHeight.toFloat())
            viewRect.set(0f, 0f, vw, vh)
            baseMatrix.reset()
            baseMatrix.setRectToRect(drawableRect, viewRect, Matrix.ScaleToFit.CENTER)
        }

        private fun clampMatrix() {
            val d = drawable ?: return
            val vw = (width - paddingLeft - paddingRight).toFloat()
            val vh = (height - paddingTop - paddingBottom).toFloat()
            if (vw <= 0f || vh <= 0f || d.intrinsicWidth <= 0 || d.intrinsicHeight <= 0) return
            drawableRect.set(0f, 0f, d.intrinsicWidth.toFloat(), d.intrinsicHeight.toFloat())
            matrixState.mapRect(mappedRect, drawableRect)
            val dx =
                when {
                    mappedRect.width() <= vw -> (vw - mappedRect.width()) / 2f - mappedRect.left
                    mappedRect.left > 0f -> -mappedRect.left
                    mappedRect.right < vw -> vw - mappedRect.right
                    else -> 0f
                }
            val dy =
                when {
                    mappedRect.height() <= vh -> (vh - mappedRect.height()) / 2f - mappedRect.top
                    mappedRect.top > 0f -> -mappedRect.top
                    mappedRect.bottom < vh -> vh - mappedRect.bottom
                    else -> 0f
                }
            if (dx != 0f || dy != 0f) {
                matrixState.postTranslate(dx, dy)
            }
        }

        private fun updateZoomAccessibility() {
            ViewCompat.setStateDescription(
                this,
                if (currentScale > 1.05f) "${(currentScale * 100).toInt()}%" else "100%",
            )
        }

        private fun toggleZoomAt(focusX: Float, focusY: Float) {
            if (currentScale > 1.05f) {
                resetZoom()
            } else {
                computeBaseMatrix()
                currentScale = 2.5f
                scaleType = ScaleType.MATRIX
                matrixState.set(baseMatrix)
                matrixState.postScale(currentScale, currentScale, focusX, focusY)
                clampMatrix()
                imageMatrix = matrixState
                updateZoomAccessibility()
            }
        }

        private fun resetZoom() {
            currentScale = 1f
            computeBaseMatrix()
            matrixState.set(baseMatrix)
            scaleType = ScaleType.FIT_CENTER
            updateZoomAccessibility()
        }

        override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
            super.onSizeChanged(w, h, oldw, oldh)
            if (currentScale <= 1.05f) {
                computeBaseMatrix()
                matrixState.set(baseMatrix)
            } else {
                clampMatrix()
                imageMatrix = matrixState
            }
        }

        override fun setImageBitmap(bm: Bitmap?) {
            super.setImageBitmap(bm)
            resetZoom()
        }

        override fun performClick(): Boolean {
            super.performClick()
            return true
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            scaleDetector.onTouchEvent(event)
            gestureDetector.onTouchEvent(event)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    lastX = event.x
                    lastY = event.y
                }
                MotionEvent.ACTION_MOVE -> {
                    if (currentScale > 1.05f && !scaleDetector.isInProgress) {
                        parent?.requestDisallowInterceptTouchEvent(true)
                        matrixState.postTranslate(event.x - lastX, event.y - lastY)
                        clampMatrix()
                        imageMatrix = matrixState
                        lastX = event.x
                        lastY = event.y
                    }
                }
            }
            return true
        }
    }

    private inner class PdfPages(val renderer: PdfRenderer, val count: Int, val sessionJob: Job) :
        androidx.recyclerview.widget.RecyclerView.Adapter<PdfPages.Page>() {
        inner class Page(val container: FrameLayout, val image: ImageView, val error: TextView) :
            androidx.recyclerview.widget.RecyclerView.ViewHolder(container) {
            var job: Job? = null
        }

        override fun getItemCount() = count

        override fun onCreateViewHolder(parent: android.view.ViewGroup, type: Int): Page {
            val container =
                FrameLayout(parent.context).apply {
                    layoutParams =
                        androidx.recyclerview.widget.RecyclerView.LayoutParams(-1, dp(420))
                }
            val image =
                ImageView(parent.context).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
            val error = richLabel(getString(R.string.kithwire_previewUnavailable), true)
            container.addView(image, FrameLayout.LayoutParams(-1, -1))
            container.addView(error)
            return Page(container, image, error)
        }

        override fun onBindViewHolder(holder: Page, position: Int) {
            holder.job?.cancel()
            holder.image.setImageDrawable(null)
            holder.error.visibility = android.view.View.GONE
            holder.image.contentDescription = getString(R.string.kithwire_page, position + 1)
            holder.job =
                lifecycleScope.launch(sessionJob) {
                    try {
                        val bitmap =
                            withContext(Dispatchers.IO) {
                                pdfMutex.withLock {
                                    if (pdfRenderer !== renderer || isDestroyed || isFinishing) {
                                        throw CancellationException("PDF closed")
                                    }
                                    renderer.openPage(position).use { page ->
                                        val pageWidth = page.width.coerceAtLeast(1)
                                        val pageHeight = page.height.coerceAtLeast(1)
                                        val maxWidth =
                                            minOf(resources.displayMetrics.widthPixels, 1200)
                                                .coerceAtLeast(1)
                                        val scale =
                                            minOf(
                                                maxWidth.toFloat() / pageWidth,
                                                MAX_PDF_BITMAP_PX.toFloat() / pageHeight,
                                            )
                                        val bmpWidth =
                                            (pageWidth * scale).toInt().coerceIn(1, maxWidth)
                                        val bmpHeight =
                                            (pageHeight * scale)
                                                .toInt()
                                                .coerceIn(1, MAX_PDF_BITMAP_PX)
                                        Bitmap.createBitmap(
                                                bmpWidth,
                                                bmpHeight,
                                                Bitmap.Config.ARGB_8888,
                                            )
                                            .also {
                                                it.eraseColor(Color.WHITE)
                                                page.render(
                                                    it,
                                                    null,
                                                    null,
                                                    PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY,
                                                )
                                            }
                                    }
                                }
                            }
                        holder.image.setImageBitmap(bitmap)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        holder.error.visibility = android.view.View.VISIBLE
                    }
                }
        }

        override fun onViewRecycled(holder: Page) {
            holder.job?.cancel()
            holder.job = null
            holder.image.setImageDrawable(null)
        }
    }

    private companion object {
        const val TAG = "KithwireAttachment"
        const val MAX_PDF_BITMAP_PX = 2048
    }
}
