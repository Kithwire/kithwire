package io.github.kithwire.uikit

import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.Composable
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.ViewCompat

@Composable
fun KithwireChannelScreen(channelId: String) {
    AndroidView(
        factory = { context ->
            val activity =
                generateSequence(context) { (it as? android.content.ContextWrapper)?.baseContext }
                    .filterIsInstance<androidx.fragment.app.FragmentActivity>()
                    .first()
            androidx.fragment.app.FragmentContainerView(context).apply {
                id = View.generateViewId()
                layoutParams =
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                addOnAttachStateChangeListener(
                    object : View.OnAttachStateChangeListener {
                        override fun onViewAttachedToWindow(v: View) {
                            ViewCompat.requestApplyInsets(v)
                        }

                        override fun onViewDetachedFromWindow(v: View) = Unit
                    }
                )
                activity.supportFragmentManager
                    .beginTransaction()
                    .replace(id, KithwireFragmentProviders.channel(channelId), "kithwire.$id")
                    .commit()
            }
        },
        onRelease = { view ->
            val activity =
                generateSequence(view.context) {
                        (it as? android.content.ContextWrapper)?.baseContext
                    }
                    .filterIsInstance<androidx.fragment.app.FragmentActivity>()
                    .first()
            activity.supportFragmentManager.findFragmentById(view.id)?.let {
                activity.supportFragmentManager
                    .beginTransaction()
                    .remove(it)
                    .commitAllowingStateLoss()
            }
        },
    )
}
