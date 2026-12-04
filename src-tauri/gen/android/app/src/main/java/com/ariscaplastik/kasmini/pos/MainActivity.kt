package com.ariscaplastik.kasmini.pos

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.text.TextUtils
import android.util.Base64
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File

class MainActivity : TauriActivity() {
  private var appWebView: WebView? = null
  private var exitDialog: AlertDialog? = null
  // Hold strong references to offscreen print WebViews until Android PrintManager finishes rendering
  private val activePrintWebViews = mutableSetOf<WebView>()
  private val mainHandler = Handler(Looper.getMainLooper())
  private lateinit var btPermissionLauncher: ActivityResultLauncher<Array<String>>

  // Override Tauri's default immediate-exit back navigation with smart modal/route + exit confirmation
  override val handleBackNavigation: Boolean = false

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    webView.addJavascriptInterface(AriscaNativeBridge(), "AriscaNative")
  }

  private fun sharedCacheDir(): File {
    val dir = File(cacheDir, "shared")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  private fun schedulePrintWebViewCleanup(wv: WebView) {
    mainHandler.postDelayed({
      activePrintWebViews.remove(wv)
      try {
        wv.destroy()
      } catch (_: Exception) {
        // Ignore
      }
    }, 60_000L)
  }

  private inner class AriscaNativeBridge {
    @JavascriptInterface
    fun requestBluetoothPermissions(): String {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        return "granted"
      }
      val needed = arrayOf(
        Manifest.permission.BLUETOOTH_CONNECT,
        Manifest.permission.BLUETOOTH_SCAN
      ).filter {
        ContextCompat.checkSelfPermission(this@MainActivity, it) != PackageManager.PERMISSION_GRANTED
      }
      if (needed.isEmpty()) {
        return "granted"
      }
      runOnUiThread {
        if (!isFinishing && !isDestroyed) {
          try {
            btPermissionLauncher.launch(needed.toTypedArray())
          } catch (_: Exception) {
            // Ignore if launcher unavailable
          }
        }
      }
      return "requested"
    }

    @JavascriptInterface
    fun shareWhatsApp(title: String, text: String): String {
      return launchShareIntent(title, text, preferWhatsApp = true)
    }

    @JavascriptInterface
    fun shareWhatsAppImage(title: String, caption: String, base64Png: String, filename: String): String {
      val safeTitle = if (title.isBlank()) "Bagikan Struk" else title
      val safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "struk_arisca.png" }
      val pngBytes = try {
        Base64.decode(base64Png, Base64.DEFAULT)
      } catch (_: Exception) {
        return launchShareIntent(safeTitle, caption, preferWhatsApp = true)
      }

      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        try {
          val outFile = File(sharedCacheDir(), safeName)
          outFile.writeBytes(pngBytes)
          val imageUri = FileProvider.getUriForFile(
            this@MainActivity,
            "${applicationContext.packageName}.fileprovider",
            outFile
          )
          val baseIntent = Intent(Intent.ACTION_SEND).apply {
            type = "image/png"
            putExtra(Intent.EXTRA_STREAM, imageUri)
            putExtra(Intent.EXTRA_SUBJECT, safeTitle)
            putExtra(Intent.EXTRA_TEXT, caption)
            clipData = ClipData.newUri(contentResolver, safeTitle, imageUri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
          }

          val hasWa = isPackageInstalled("com.whatsapp")
          val hasWaBiz = isPackageInstalled("com.whatsapp.w4b")
          if (hasWa && !hasWaBiz) {
            try {
              val waIntent = Intent(baseIntent).apply { setPackage("com.whatsapp") }
              startActivity(waIntent)
              return@runOnUiThread
            } catch (_: Exception) {
              // Fall back to chooser below
            }
          } else if (hasWaBiz && !hasWa) {
            try {
              val waBizIntent = Intent(baseIntent).apply { setPackage("com.whatsapp.w4b") }
              startActivity(waBizIntent)
              return@runOnUiThread
            } catch (_: Exception) {
              // Fall back to chooser below
            }
          }

          val chooser = Intent.createChooser(baseIntent, safeTitle).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          startActivity(chooser)
        } catch (_: Exception) {
          launchShareIntent(safeTitle, caption, preferWhatsApp = true)
        }
      }
      return "shared_image"
    }

    @JavascriptInterface
    fun shareText(title: String, text: String): String {
      return launchShareIntent(title, text, preferWhatsApp = false)
    }

    @JavascriptInterface
    fun copyText(text: String): Boolean {
      return try {
        runOnUiThread {
          val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
          cm?.setPrimaryClip(ClipData.newPlainText("Struk Arisca POS", text))
        }
        true
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun printCurrentPage(title: String): Boolean {
      val safeTitle = if (title.isBlank()) "Laporan Arisca POS" else title
      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        val wv = appWebView ?: return@runOnUiThread
        try {
          val printManager = getSystemService(Context.PRINT_SERVICE) as? PrintManager ?: return@runOnUiThread
          val adapter = wv.createPrintDocumentAdapter(safeTitle)
          val attrs = PrintAttributes.Builder()
            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
            .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
            .build()
          printManager.print(safeTitle, adapter, attrs)
        } catch (_: Exception) {
          // Ignore if print service unavailable
        }
      }
      return true
    }

    @JavascriptInterface
    fun printHtml(title: String, html: String): Boolean {
      val safeTitle = if (title.isBlank()) "Dokumen Arisca POS" else title
      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        try {
          val printWv = WebView(this@MainActivity)
          activePrintWebViews.add(printWv)
          printWv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = false

            override fun onPageFinished(view: WebView, url: String?) {
              try {
                val printManager = getSystemService(Context.PRINT_SERVICE) as? PrintManager
                if (printManager != null) {
                  val adapter = view.createPrintDocumentAdapter(safeTitle)
                  val attrs = PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                    .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                    .build()
                  printManager.print(safeTitle, adapter, attrs)
                }
              } catch (_: Exception) {
                // Ignore if print service unavailable
              } finally {
                schedulePrintWebViewCleanup(view)
              }
            }
          }
          printWv.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
        } catch (_: Exception) {
          // Ignore
        }
      }
      return true
    }

    @JavascriptInterface
    fun printReceipt(title: String, receiptText: String, paperWidthMm: Int): Boolean {
      val safeTitle = if (title.isBlank()) "Struk Arisca POS" else title
      val escaped = TextUtils.htmlEncode(receiptText)
      val widthCss = if (paperWidthMm >= 80) "76mm" else "54mm"
      val html = """
        <!DOCTYPE html>
        <html lang="id">
        <head>
          <meta charset="utf-8" />
          <style>
            @page { margin: 4mm; }
            body {
              margin: 0;
              padding: 8px;
              background: #ffffff;
              color: #000000;
              font-family: "Courier New", Courier, monospace;
              font-size: 11px;
              line-height: 1.35;
            }
            pre {
              margin: 0 auto;
              width: $widthCss;
              max-width: 100%;
              white-space: pre-wrap;
              word-break: break-word;
              font-family: "Courier New", Courier, monospace;
              font-size: 11px;
              line-height: 1.35;
            }
          </style>
        </head>
        <body><pre>$escaped</pre></body>
        </html>
      """.trimIndent()

      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        try {
          val printWv = WebView(this@MainActivity)
          activePrintWebViews.add(printWv)
          printWv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = false

            override fun onPageFinished(view: WebView, url: String?) {
              try {
                val printManager = getSystemService(Context.PRINT_SERVICE) as? PrintManager
                if (printManager != null) {
                  val adapter = view.createPrintDocumentAdapter(safeTitle)
                  val attrs = PrintAttributes.Builder()
                    .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
                    .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                    .build()
                  printManager.print(safeTitle, adapter, attrs)
                }
              } catch (_: Exception) {
                // Ignore
              } finally {
                schedulePrintWebViewCleanup(view)
              }
            }
          }
          printWv.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
        } catch (_: Exception) {
          // Ignore
        }
      }
      return true
    }

    @JavascriptInterface
    fun saveAndShareFile(filename: String, content: String, mime: String): String {
      return persistAndShareBytes(filename, content.toByteArray(Charsets.UTF_8), mime)
    }

    @JavascriptInterface
    fun saveAndShareBinaryFile(filename: String, base64Data: String, mime: String): String {
      val bytes = try {
        Base64.decode(base64Data, Base64.DEFAULT)
      } catch (_: Exception) {
        return "error"
      }
      return persistAndShareBytes(filename, bytes, mime)
    }
  }

  private fun persistAndShareBytes(filename: String, bytes: ByteArray, mime: String): String {
    val safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "arisca_export.bin" }
    val cleanMime = mime.substringBefore(';').ifBlank { "application/octet-stream" }

    var savedToDownloads = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      try {
        val values = ContentValues().apply {
          put(MediaStore.Downloads.DISPLAY_NAME, safeName)
          put(MediaStore.Downloads.MIME_TYPE, cleanMime)
          put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        if (uri != null) {
          contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
          savedToDownloads = true
        }
      } catch (_: Exception) {
        // Proceed to share sheet fallback
      }
    }

    runOnUiThread {
      if (isFinishing || isDestroyed) return@runOnUiThread
      try {
        val outFile = File(sharedCacheDir(), safeName)
        outFile.writeBytes(bytes)
        val fileUri = FileProvider.getUriForFile(
          this@MainActivity,
          "${applicationContext.packageName}.fileprovider",
          outFile
        )
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
          type = cleanMime
          putExtra(Intent.EXTRA_SUBJECT, safeName)
          putExtra(Intent.EXTRA_STREAM, fileUri)
          clipData = ClipData.newUri(contentResolver, safeName, fileUri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val chooser = Intent.createChooser(shareIntent, "Bagikan / Simpan $safeName").apply {
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(chooser)
      } catch (_: Exception) {
        // Ignore if share fails
      }
    }
    return if (savedToDownloads) "saved_and_shared" else "shared"
  }

  private fun isPackageInstalled(pkg: String): Boolean {
    return try {
      packageManager.getLaunchIntentForPackage(pkg) != null
    } catch (_: Exception) {
      false
    }
  }

  private fun launchShareIntent(title: String, text: String, preferWhatsApp: Boolean): String {
    val safeTitle = if (title.isBlank()) "Bagikan Struk" else title
    var mode = "shared"
    runOnUiThread {
      if (isFinishing || isDestroyed) return@runOnUiThread
      try {
        val baseIntent = Intent(Intent.ACTION_SEND).apply {
          type = "text/plain"
          putExtra(Intent.EXTRA_SUBJECT, safeTitle)
          putExtra(Intent.EXTRA_TEXT, text)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        if (preferWhatsApp) {
          val hasWa = isPackageInstalled("com.whatsapp")
          val hasWaBiz = isPackageInstalled("com.whatsapp.w4b")
          if (hasWa && !hasWaBiz) {
            try {
              val waIntent = Intent(baseIntent).apply { setPackage("com.whatsapp") }
              startActivity(waIntent)
              return@runOnUiThread
            } catch (_: Exception) {
              // Fall back to chooser below
            }
          } else if (hasWaBiz && !hasWa) {
            try {
              val waBizIntent = Intent(baseIntent).apply { setPackage("com.whatsapp.w4b") }
              startActivity(waBizIntent)
              return@runOnUiThread
            } catch (_: Exception) {
              // Fall back to chooser below
            }
          }
        }

        val chooser = Intent.createChooser(baseIntent, safeTitle).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(chooser)
      } catch (_: Exception) {
        try {
          val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
          cm?.setPrimaryClip(ClipData.newPlainText(safeTitle, text))
          mode = "copied"
        } catch (_: Exception) {
          mode = "error"
        }
      }
    }
    return mode
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    btPermissionLauncher = registerForActivityResult(
      ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
      // Handled asynchronously; user can immediately tap "Pindai Ulang Printer"
    }

    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.parseColor("#134E3E")),
      navigationBarStyle = SystemBarStyle.light(Color.parseColor("#FFFFFF"), Color.parseColor("#134E3E"))
    )
    super.onCreate(savedInstanceState)

    val insetsController = WindowInsetsControllerCompat(window, window.decorView)
    insetsController.isAppearanceLightStatusBars = false
    insetsController.isAppearanceLightNavigationBars = true

    val content = findViewById<View>(android.R.id.content)
    var topBarHeight = 0

    val splitBg = object : Drawable() {
      private val topPaint = Paint().apply { color = Color.parseColor("#134E3E") }
      private val bottomPaint = Paint().apply { color = Color.parseColor("#FFFFFF") }

      override fun draw(canvas: Canvas) {
        val b = bounds
        val splitY = topBarHeight.coerceIn(0, b.height())
        if (splitY > 0) {
          canvas.drawRect(b.left.toFloat(), b.top.toFloat(), b.right.toFloat(), (b.top + splitY).toFloat(), topPaint)
        }
        canvas.drawRect(b.left.toFloat(), (b.top + splitY).toFloat(), b.right.toFloat(), b.bottom.toFloat(), bottomPaint)
      }

      override fun setAlpha(alpha: Int) {}
      override fun setColorFilter(colorFilter: ColorFilter?) {}
      @Deprecated("Deprecated in Java")
      override fun getOpacity(): Int = PixelFormat.OPAQUE
    }
    content.background = splitBg

    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val bottomInset = maxOf(sysBars.bottom, ime.bottom)
      topBarHeight = sysBars.top
      view.setPadding(sysBars.left, sysBars.top, sysBars.right, bottomInset)
      splitBg.invalidateSelf()
      insets
    }
    ViewCompat.requestApplyInsets(content)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = appWebView
        if (wv == null) {
          showExitConfirmDialog()
          return
        }
        wv.evaluateJavascript(
          "(function(){ try { return window.__ariscaHandleAndroidBack ? window.__ariscaHandleAndroidBack() : false; } catch(e) { return false; } })()"
        ) { result ->
          if (result != "true") {
            showExitConfirmDialog()
          }
        }
      }
    })
  }

  override fun onDestroy() {
    for (wv in activePrintWebViews) {
      try {
        wv.destroy()
      } catch (_: Exception) {
        // Ignore
      }
    }
    activePrintWebViews.clear()
    super.onDestroy()
  }

  private fun showExitConfirmDialog() {
    runOnUiThread {
      if (isFinishing || isDestroyed) return@runOnUiThread
      if (exitDialog?.isShowing == true) return@runOnUiThread
      exitDialog = AlertDialog.Builder(this)
        .setTitle("Keluar dari Arisca POS?")
        .setMessage("Apakah Anda yakin ingin keluar dari aplikasi? Pastikan transaksi yang sedang berjalan sudah disimpan.")
        .setNegativeButton("Batal") { dialog, _ -> dialog.dismiss() }
        .setPositiveButton("Ya, Keluar") { _, _ -> finishAffinity() }
        .setCancelable(true)
        .show()
    }
  }
}
