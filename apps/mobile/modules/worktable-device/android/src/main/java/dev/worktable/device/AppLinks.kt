package dev.worktable.device

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.verify.domain.DomainVerificationManager
import android.content.pm.verify.domain.DomainVerificationUserState
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File
import java.net.URI

internal fun linkHosts(context: Context): Map<String, Boolean> {
  if (Build.VERSION.SDK_INT < 31) return emptyMap()
  val state = context.getSystemService(DomainVerificationManager::class.java)
    .getDomainVerificationUserState(context.packageName) ?: return emptyMap()
  return state.hostToStateMap.mapValues { (_, status) ->
    state.isLinkHandlingAllowed && (status == DomainVerificationUserState.DOMAIN_STATE_VERIFIED ||
      status == DomainVerificationUserState.DOMAIN_STATE_SELECTED)
  }
}

internal fun linkSettings(activity: Activity) {
  val app = Uri.parse("package:" + activity.packageName)
  if (Build.VERSION.SDK_INT >= 31) {
    try {
      activity.startActivity(Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, app))
      return
    } catch (_: ActivityNotFoundException) { /* Some vendors only expose App info. */ }
  }
  activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
}

// An unmatched Worktable link could bring us straight back through ACTION_VIEW.
// Use the default browser, or let the person pick one without offering this app.
internal fun openBrowser(activity: Activity, url: String) {
  val link = URI(url)
  require(link.scheme in setOf("https", "http") && link.host != null && link.rawUserInfo == null)
  val browser = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.invalid/"))
    .addCategory(Intent.CATEGORY_BROWSABLE).resolveActivity(activity.packageManager)
  val view = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
  if (browser != null && browser.packageName != "android" && browser.packageName != activity.packageName) {
    activity.startActivity(view.setPackage(browser.packageName))
  } else {
    activity.startActivity(Intent.createChooser(view, null)
      .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(activity.componentName)))
  }
}

/** Show one of the app's own files in whichever app opens that kind. */
internal fun openFile(activity: Activity, uri: String) {
  val file = File(requireNotNull(Uri.parse(uri).path)).canonicalFile
  require(file.isFile && listOf(activity.cacheDir, activity.filesDir).any { file.startsWith(it.canonicalFile) })
  // Declared by expo-file-system, which covers the same two folders.
  val shared = FileProvider.getUriForFile(activity, "${activity.packageName}.FileSystemFileProvider", file)
  val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "*/*"
  activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(shared, type)
    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
}
