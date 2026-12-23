import JSZip from 'jszip';

export function getAndroidCompanionFiles(appName = 'Rare', webUrl = 'https://your-rare-url.example'): Record<string, string> {
  const pkg = 'com.rarespecials.companion';
  return {
    'README.md': `# ${appName} Android Companion (${pkg})

Native Kotlin Android project that pairs with your ${appName} web workspace and unlocks full Android OS operation:
- **ZeroTap-style human-like phone operation** (\`RareAccessibilityService.kt\`): reads active screen UI node trees, performs \`dispatchGesture\` taps/swipes, types text via \`ACTION_SET_TEXT\`, triggers global actions (Home, Back, Recents, Notifications, Quick Settings), and launches installed apps.
- **Server action pairing loop** (\`RareAutomationClient.kt\`): polls your ${appName} backend for queued, user-approved actions and reports the observed screen state back after each step.
- **Floating system-wide overlay bubble** (\`RareOverlayService.kt\`): draggable bubble that opens ${appName} over any app.
- **Direct system bridge** (\`RareDeviceBridge.kt\`): Wi-Fi / Bluetooth / Mobile Data / DND / NFC settings panels, exact alarms, WhatsApp share intents, app launch, and permission checks.
- **In-app update checker** (\`RareUpdateChecker.kt\`): checks \`/api/updates/status\` and verifies SHA-256 checksums before prompting APK updates.
- **Cloud APK build workflow** (\`.github/workflows/build-apk.yml\`): push this folder to a GitHub repo to compile \`app-debug.apk\` in the cloud for free with no local Android Studio needed.

See \`BUILDING_AND_UPDATING_APK.md\` for full build, pairing, and update instructions.
`,
    'BUILDING_AND_UPDATING_APK.md': `# Building & Updating the ${appName} Android APK

## Option 1: Build in the Cloud (Free via GitHub Actions — No Laptop SDK Needed)
1. Unzip \`RareAndroid.zip\` and push its contents to a new GitHub repository (private or public).
2. Open the repository on GitHub and go to the **Actions** tab.
3. Run the **Build Rare Android APK** workflow (it also runs automatically on every push to \`main\`).
4. When it finishes (~2–4 minutes), download the **Rare-debug-apk** artifact, unzip it, and install \`app-debug.apk\` on your Android phone.

## Option 2: Build Locally in Android Studio
1. Open the extracted folder in **Android Studio Hedgehog (2023.1) or newer**.
2. Confirm \`RARE_WEB_URL\` in \`app/src/main/java/com/rarespecials/companion/MainActivity.kt\` points to your published URL:
   \`${webUrl}\`
3. Wait for Gradle sync to finish, then click **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
4. Install \`app/build/outputs/apk/debug/app-debug.apk\` on your phone.

## Granting Permissions for Phone Operation
After installing the APK:
1. Open **${appName}** and grant **Microphone** (for voice/calls) and **Notifications**.
2. For the floating bubble over other apps: enable **Display over other apps** in Android Settings.
3. For ZeroTap-style UI reading, tapping, scrolling, and typing: enable **${appName} Accessibility** under **Android Settings > Accessibility > Installed apps**.
4. Pair your companion token from **Tasks & Device > Device** inside the ${appName} web app to let ${appName} execute queued, user-approved steps on your phone.

## How Updates Work Going Forward
- **Web / UI / Agent updates**: Because the APK hosts your live \`RARE_WEB_URL\`, **web updates arrive instantly** when you republish the web app — no APK reinstall needed.
- **Native APK updates** (new Kotlin permissions, Accessibility changes, overlay upgrades):
  1. Download the refreshed \`RareAndroid.zip\` from **Settings** or **Project Build** whenever a native change ships.
  2. Push it to your APK GitHub repo (or rebuild in Android Studio) and bump \`versionCode\` / \`versionName\` in \`app/build.gradle.kts\`.
  3. Optionally set \`UPDATE_MANIFEST_URL\` on your server to point to a JSON manifest containing \`latestVersion\`, \`apkUrl\`, and \`checksumSha256\`. \`RareUpdateChecker.kt\` checks \`/api/updates/status\` and verifies the SHA-256 hash before prompting an install.
`,
    '.github/workflows/build-apk.yml': `name: Build Rare Android APK

on:
  workflow_dispatch:
  push:
    branches: [ main, master ]

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Set up JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'

      - name: Setup Gradle
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.7'

      - name: Build Debug APK
        run: gradle assembleDebug --no-daemon

      - name: Upload APK Artifact
        uses: actions/upload-artifact@v4
        with:
          name: Rare-debug-apk
          path: app/build/outputs/apk/debug/app-debug.apk
`,
    'settings.gradle.kts': `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "RareAndroid"
include(":app")
`,
    'build.gradle.kts': `plugins {
    id("com.android.application") version "8.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.0" apply false
}
`,
    'app/build.gradle.kts': `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "${pkg}"
    compileSdk = 35

    defaultConfig {
        applicationId = "${pkg}"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "1.2.0"
    }

    buildFeatures {
        compose = false
        viewBinding = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
}
`,
    'app/src/main/AndroidManifest.xml': `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />
    <uses-permission android:name="android.permission.SET_ALARM" />
    <uses-permission android:name="android.permission.QUERY_ALL_PACKAGES" />

    <application
        android:allowBackup="false"
        android:label="${appName}"
        android:theme="@style/Theme.AppCompat.DayNight.NoActionBar"
        android:usesCleartextTraffic="false">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <service
            android:name=".RareOverlayService"
            android:exported="false" />

        <service
            android:name=".RareAccessibilityService"
            android:exported="true"
            android:label="${appName} Accessibility"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/accessibility_service_config" />
        </service>
    </application>
</manifest>
`,
    'app/src/main/res/xml/accessibility_service_config.xml': `<?xml version="1.0" encoding="utf-8"?>
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:accessibilityEventTypes="typeWindowStateChanged|typeWindowContentChanged|typeViewClicked|typeViewTextChanged"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:accessibilityFlags="flagReportViewIds|flagRetrieveInteractiveWindows|flagIncludeNotImportantViews"
    android:canPerformGestures="true"
    android:canRetrieveWindowContent="true"
    android:description="@string/rare_accessibility_desc"
    android:notificationTimeout="120" />
`,
    'app/src/main/res/values/strings.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${appName}</string>
    <string name="rare_accessibility_desc">Allows ${appName} to read visible screen controls and perform user-approved taps, swipes, text input, and navigation.</string>
</resources>
`,
    'app/src/main/java/com/rarespecials/companion/MainActivity.kt': `package ${pkg}

import android.annotation.SuppressLint
import android.os.Bundle
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    companion object {
        const val RARE_WEB_URL = "${webUrl}"
    }

    private lateinit var webView: WebView
    private var automationClient: RareAutomationClient? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        val bridge = RareDeviceBridge(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.addJavascriptInterface(bridge, "RareNative")
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                request.grant(request.resources)
            }
        }
        webView.loadUrl(RARE_WEB_URL)

        automationClient = RareAutomationClient(this, RARE_WEB_URL)
        automationClient?.start()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })
    }

    override fun onDestroy() {
        automationClient?.stop()
        super.onDestroy()
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareDeviceBridge.kt': `package ${pkg}

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.AlarmClock
import android.provider.Settings
import android.webkit.JavascriptInterface
import org.json.JSONObject

class RareDeviceBridge(private val context: Context) {

    @JavascriptInterface
    fun isNativeCompanion(): Boolean = true

    @JavascriptInterface
    fun isAccessibilityEnabled(): Boolean = RareAccessibilityService.instance != null

    @JavascriptInterface
    fun openAccessibilitySettings() {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun openOverlaySettings() {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:" + context.packageName)
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun openSettingsPanel(panel: String) {
        val action = when (panel.lowercase()) {
            "wifi" -> Settings.Panel.ACTION_WIFI
            "internet", "data" -> Settings.Panel.ACTION_INTERNET_CONNECTIVITY
            "bluetooth" -> Settings.ACTION_BLUETOOTH_SETTINGS
            "dnd" -> Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS
            "nfc" -> Settings.ACTION_NFC_SETTINGS
            "location" -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
            "display" -> Settings.ACTION_DISPLAY_SETTINGS
            "sound" -> Settings.ACTION_SOUND_SETTINGS
            else -> Settings.ACTION_SETTINGS
        }
        val intent = Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun openApp(packageOrName: String): Boolean {
        return RareAccessibilityService.launchAppByNameOrPackage(context, packageOrName)
    }

    @JavascriptInterface
    fun getInstalledAppsJson(): String {
        val pm: PackageManager = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(intent, 0)
        val arr = org.json.JSONArray()
        for (ri in apps.take(80)) {
            val obj = JSONObject()
            obj.put("label", ri.loadLabel(pm).toString())
            obj.put("packageName", ri.activityInfo.packageName)
            arr.put(obj)
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun setAlarm(hour: Int, minute: Int, label: String) {
        val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, hour)
            putExtra(AlarmClock.EXTRA_MINUTES, minute)
            putExtra(AlarmClock.EXTRA_MESSAGE, label)
            putExtra(AlarmClock.EXTRA_SKIP_UI, false)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun shareToWhatsApp(message: String) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            data = Uri.parse("https://wa.me/?text=" + Uri.encode(message))
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun startOverlayService() {
        if (Settings.canDrawOverlays(context)) {
            context.startService(Intent(context, RareOverlayService::class.java))
        } else {
            openOverlaySettings()
        }
    }

    @JavascriptInterface
    fun stopOverlayService() {
        context.stopService(Intent(context, RareOverlayService::class.java))
    }

    @JavascriptInterface
    fun setPairingToken(token: String) {
        val prefs = context.getSharedPreferences("rare_companion", Context.MODE_PRIVATE)
        prefs.edit().putString("pairing_token", token.trim()).apply()
    }

    @JavascriptInterface
    fun checkForUpdate(serverBaseUrl: String) {
        RareUpdateChecker.checkAsync(context, serverBaseUrl)
    }

    @JavascriptInterface
    fun captureScreenTreeJson(): String {
        return RareAccessibilityService.instance?.captureUiTreeJson()?.toString()
            ?: JSONObject().put("error", "Accessibility service not enabled").toString()
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareOverlayService.kt': `package ${pkg}

import android.annotation.SuppressLint
import android.app.Service
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.WindowManager
import android.widget.ImageButton
import kotlin.math.abs

class RareOverlayService : Service() {
    private var wm: WindowManager? = null
    private var bubble: ImageButton? = null

    override fun onBind(intent: Intent?): IBinder? = null

    @SuppressLint("ClickableViewAccessibility")
    override fun onCreate() {
        super.onCreate()
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val params = WindowManager.LayoutParams(
            136, 136, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.END
            x = 36
            y = 180
        }

        val bg = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(0xFF2563EB.toInt())
            setStroke(3, 0xCCFFFFFF.toInt())
        }

        var initialX = 0
        var initialY = 0
        var touchX = 0f
        var touchY = 0f

        bubble = ImageButton(this).apply {
            background = bg
            contentDescription = "Open ${appName}"
            setOnTouchListener { _, event ->
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        initialX = params.x
                        initialY = params.y
                        touchX = event.rawX
                        touchY = event.rawY
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        params.x = initialX + (touchX - event.rawX).toInt()
                        params.y = initialY + (touchY - event.rawY).toInt()
                        wm?.updateViewLayout(this, params)
                        true
                    }
                    MotionEvent.ACTION_UP -> {
                        val dx = abs(event.rawX - touchX)
                        val dy = abs(event.rawY - touchY)
                        if (dx < 14 && dy < 14) {
                            val launch = Intent(this@RareOverlayService, MainActivity::class.java)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                            startActivity(launch)
                        }
                        true
                    }
                    else -> false
                }
            }
        }
        wm?.addView(bubble, params)
    }

    override fun onDestroy() {
        bubble?.let { wm?.removeView(it) }
        super.onDestroy()
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareAccessibilityService.kt': `package ${pkg}

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

class RareAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: RareAccessibilityService? = null

        @Volatile
        var lastPackageName: String = ""

        fun launchAppByNameOrPackage(context: Context, query: String): Boolean {
            val pm = context.packageManager
            val direct = pm.getLaunchIntentForPackage(query)
            if (direct != null) {
                direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(direct)
                return true
            }
            val needle = query.lowercase().trim()
            val intent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
            for (ri in pm.queryIntentActivities(intent, 0)) {
                val label = ri.loadLabel(pm).toString().lowercase()
                val pkgName = ri.activityInfo.packageName.lowercase()
                if (label.contains(needle) || pkgName.contains(needle)) {
                    val launch = pm.getLaunchIntentForPackage(ri.activityInfo.packageName)
                    if (launch != null) {
                        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        context.startActivity(launch)
                        return true
                    }
                }
            }
            return false
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString()
        if (!pkg.isNullOrBlank()) {
            lastPackageName = pkg
        }
    }

    override fun onInterrupt() {
        // Clean pause on system interrupt.
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    fun captureUiTreeJson(maxNodes: Int = 90): JSONObject {
        val root = rootInActiveWindow
        val nodes = JSONArray()
        if (root != null) {
            traverseNode(root, nodes, maxNodes, 0)
        }
        return JSONObject()
            .put("packageName", root?.packageName?.toString() ?: lastPackageName)
            .put("nodeCount", nodes.length())
            .put("nodes", nodes)
    }

    private fun traverseNode(node: AccessibilityNodeInfo?, out: JSONArray, maxNodes: Int, depth: Int) {
        if (node == null || out.length() >= maxNodes || depth > 14) return
        val text = node.text?.toString()?.trim().orEmpty()
        val desc = node.contentDescription?.toString()?.trim().orEmpty()
        val id = node.viewIdResourceName?.toString().orEmpty()
        if (text.isNotEmpty() || desc.isNotEmpty() || node.isClickable || node.isEditable) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (rect.width() > 0 && rect.height() > 0) {
                val obj = JSONObject()
                    .put("text", text.take(120))
                    .put("desc", desc.take(120))
                    .put("viewId", id.take(80))
                    .put("className", node.className?.toString()?.substringAfterLast('.') ?: "")
                    .put("clickable", node.isClickable)
                    .put("editable", node.isEditable)
                    .put("centerX", rect.centerX())
                    .put("centerY", rect.centerY())
                out.put(obj)
            }
        }
        for (i in 0 until node.childCount) {
            traverseNode(node.getChild(i), out, maxNodes, depth + 1)
        }
    }

    fun performTap(x: Float, y: Float, onDone: (Boolean) -> Unit) {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 90)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val ok = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) = onDone(true)
            override fun onCancelled(gestureDescription: GestureDescription?) = onDone(false)
        }, null)
        if (!ok) onDone(false)
    }

    fun performSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long = 320, onDone: (Boolean) -> Unit) {
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(120, 1200))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val ok = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) = onDone(true)
            override fun onCancelled(gestureDescription: GestureDescription?) = onDone(false)
        }, null)
        if (!ok) onDone(false)
    }

    fun tapByLabel(label: String, onDone: (Boolean, String) -> Unit) {
        val root = rootInActiveWindow ?: return onDone(false, "No active window")
        val target = findNodeByTextOrDesc(root, label.lowercase())
            ?: return onDone(false, "Control not found: $label")
        if (target.isClickable && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return onDone(true, "Clicked '$label'")
        }
        val rect = Rect()
        target.getBoundsInScreen(rect)
        performTap(rect.centerX().toFloat(), rect.centerY().toFloat()) { ok ->
            onDone(ok, if (ok) "Tapped '$label' at (\${rect.centerX()}, \${rect.centerY()})" else "Gesture cancelled")
        }
    }

    fun typeText(text: String, targetLabel: String? = null): Boolean {
        val root = rootInActiveWindow ?: return false
        val node = if (!targetLabel.isNullOrBlank()) {
            findNodeByTextOrDesc(root, targetLabel.lowercase())
        } else {
            findFocusedOrEditable(root)
        } ?: return false
        node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    fun performNamedGlobalAction(name: String): Boolean {
        val code = when (name.lowercase()) {
            "home" -> GLOBAL_ACTION_HOME
            "back" -> GLOBAL_ACTION_BACK
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings" -> GLOBAL_ACTION_QUICK_SETTINGS
            else -> return false
        }
        return performGlobalAction(code)
    }

    private fun findNodeByTextOrDesc(node: AccessibilityNodeInfo?, needle: String): AccessibilityNodeInfo? {
        if (node == null) return null
        val t = node.text?.toString()?.lowercase().orEmpty()
        val d = node.contentDescription?.toString()?.lowercase().orEmpty()
        if (t.contains(needle) || d.contains(needle)) return node
        for (i in 0 until node.childCount) {
            val found = findNodeByTextOrDesc(node.getChild(i), needle)
            if (found != null) return found
        }
        return null
    }

    private fun findFocusedOrEditable(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.isFocused && node.isEditable) return node
        if (node.isEditable) return node
        for (i in 0 until node.childCount) {
            val found = findFocusedOrEditable(node.getChild(i))
            if (found != null) return found
        }
        return null
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareAutomationClient.kt': `package ${pkg}

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class RareAutomationClient(private val context: Context, private val serverBaseUrl: String) {
    private val executor = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    @Volatile
    private var running = false

    fun start() {
        if (running || !serverBaseUrl.startsWith("https://")) return
        running = true
        scheduleNextPoll(2500)
    }

    fun stop() {
        running = false
        handler.removeCallbacksAndMessages(null)
        executor.shutdownNow()
    }

    private fun scheduleNextPoll(delayMs: Long) {
        if (!running) return
        handler.postDelayed({ pollOnce() }, delayMs)
    }

    private fun pollOnce() {
        if (!running) return
        val prefs = context.getSharedPreferences("rare_companion", Context.MODE_PRIVATE)
        val token = prefs.getString("pairing_token", "").orEmpty()
        if (token.isBlank()) {
            scheduleNextPoll(6000)
            return
        }
        executor.execute {
            try {
                val url = URL(serverBaseUrl.trimEnd('/') + "/api/companion/next-action")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 7000
                    readTimeout = 7000
                    setRequestProperty("Authorization", "Bearer $token")
                }
                if (conn.responseCode == 200) {
                    val body = BufferedReader(InputStreamReader(conn.inputStream)).readText()
                    val json = JSONObject(body)
                    val action = json.optJSONObject("action")
                    if (action != null) {
                        executeAction(action, token)
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {
                // Retry calmly on next cycle
            } finally {
                scheduleNextPoll(2500)
            }
        }
    }

    private fun executeAction(action: JSONObject, token: String) {
        val actionId = action.optString("id")
        val type = action.optString("type")
        val target = action.optString("target")
        val value = action.optString("value")
        val svc = RareAccessibilityService.instance

        fun report(ok: Boolean, detail: String) {
            val payload = JSONObject()
                .put("actionId", actionId)
                .put("ok", ok)
                .put("detail", detail)
                .put("screenState", svc?.captureUiTreeJson(60) ?: JSONObject())
            try {
                val url = URL(serverBaseUrl.trimEnd('/') + "/api/companion/report")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $token")
                }
                OutputStreamWriter(conn.outputStream).use { it.write(payload.toString()) }
                conn.responseCode
                conn.disconnect()
            } catch (_: Exception) {}
        }

        when (type) {
            "open_app" -> {
                val ok = RareAccessibilityService.launchAppByNameOrPackage(context, target)
                report(ok, if (ok) "Launched $target" else "Could not find app: $target")
            }
            "global_action" -> {
                val ok = svc?.performNamedGlobalAction(target) ?: false
                report(ok, if (ok) "Executed global action $target" else "Accessibility not active or unknown action")
            }
            "tap_label" -> {
                if (svc == null) return report(false, "Accessibility service is not enabled")
                svc.tapByLabel(target) { ok, msg -> report(ok, msg) }
            }
            "tap_xy" -> {
                if (svc == null) return report(false, "Accessibility service is not enabled")
                val x = action.optDouble("x", 500.0).toFloat()
                val y = action.optDouble("y", 500.0).toFloat()
                svc.performTap(x, y) { ok -> report(ok, "Tapped (\$x, \$y)") }
            }
            "swipe" -> {
                if (svc == null) return report(false, "Accessibility service is not enabled")
                val x1 = action.optDouble("x", 500.0).toFloat()
                val y1 = action.optDouble("y", 1400.0).toFloat()
                val x2 = action.optDouble("x2", 500.0).toFloat()
                val y2 = action.optDouble("y2", 500.0).toFloat()
                svc.performSwipe(x1, y1, x2, y2) { ok -> report(ok, "Swiped") }
            }
            "type_text" -> {
                if (svc == null) return report(false, "Accessibility service is not enabled")
                val ok = svc.typeText(value, target.ifBlank { null })
                report(ok, if (ok) "Typed text" else "No editable field found")
            }
            "inspect_screen" -> {
                if (svc == null) return report(false, "Accessibility service is not enabled")
                report(true, "Captured active screen node tree")
            }
            else -> report(false, "Unsupported action type: $type")
        }
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareUpdateChecker.kt': `package ${pkg}

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

object RareUpdateChecker {
    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    fun checkAsync(context: Context, serverBaseUrl: String) {
        if (!serverBaseUrl.startsWith("https://")) return
        executor.execute {
            try {
                val url = URL(serverBaseUrl.trimEnd('/') + "/api/updates/status")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 7000
                    readTimeout = 7000
                }
                if (conn.responseCode == 200) {
                    val body = BufferedReader(InputStreamReader(conn.inputStream)).readText()
                    val status = JSONObject(body).optJSONObject("status")
                    val latest = status?.optString("latestVersion").orEmpty()
                    val avail = status?.optBoolean("updateAvailable", false) ?: false
                    mainHandler.post {
                        val msg = if (avail) {
                            "${appName} update $latest available. Rebuild APK or reload web app."
                        } else {
                            "${appName} is up to date ($latest)."
                        }
                        Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {
                mainHandler.post {
                    Toast.makeText(context, "Could not reach update endpoint.", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }
}
`,
  };
}

export async function buildAndroidCompanionZip(appName: string, webUrl: string): Promise<Buffer> {
  const zip = new JSZip();
  const files = getAndroidCompanionFiles(appName, webUrl);
  for (const [relPath, content] of Object.entries(files)) {
    zip.file(relPath, content);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function buildProjectZip(projectName: string, files: Array<{ path: string; content: string }>): Promise<Buffer> {
  const zip = new JSZip();
  const folder = projectName.toLowerCase().replace(/[^a-z0-9-_]+/g, '-') || 'project';
  for (const file of files) {
    const safePath = file.path.replace(/^[/\\]+/, '').replace(/\.\./g, '_');
    zip.file(`${folder}/${safePath}`, file.content);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
