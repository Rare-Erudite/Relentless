import JSZip from 'jszip';

export function getAndroidCompanionFiles(appName = 'Rare', webUrl = 'https://your-rare-url.example'): Record<string, string> {
  const pkg = 'com.rarespecials.companion';
  return {
    'README.md': `# ${appName} Android Companion (${pkg})

Native Kotlin Android project that connects to your ${appName} web workspace and unlocks full Android OS capabilities:
- Real Wi-Fi / Bluetooth / Mobile Data / DND system settings & intent handoff
- Floating system-wide overlay bubble (\`RareOverlayService.kt\`)
- Accessibility automation hook (\`RareAccessibilityService.kt\`)
- Exact alarm creation & WhatsApp share intent launcher (\`RareDeviceBridge.kt\`)
- Full-screen WebView hosting your ${appName} app with JS bridge (\`MainActivity.kt\`)

## Build APK in Android Studio
1. Open this folder in **Android Studio Hedgehog or newer**.
2. Set \`RARE_WEB_URL\` in \`MainActivity.kt\` (currently \`${webUrl}\`).
3. Click **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
4. Install \`app/build/outputs/apk/debug/app-debug.apk\` on your Android device.
5. Grant Microphone, Overlay (\`Display over other apps\`), and Accessibility permissions if you want system-wide overlay & action support.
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
        versionCode = 1
        versionName = "1.0.0"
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
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />
    <uses-permission android:name="android.permission.SET_ALARM" />

    <application
        android:allowBackup="true"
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
    android:accessibilityEventTypes="typeWindowStateChanged|typeViewClicked"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:canPerformGestures="true"
    android:canRetrieveWindowContent="true"
    android:notificationTimeout="100" />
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

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.addJavascriptInterface(RareDeviceBridge(this), "RareNative")
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                request.grant(request.resources)
            }
        }
        webView.loadUrl(RARE_WEB_URL)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareDeviceBridge.kt': `package ${pkg}

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.AlarmClock
import android.provider.Settings
import android.webkit.JavascriptInterface

class RareDeviceBridge(private val context: Context) {

    @JavascriptInterface
    fun openSettingsPanel(panel: String) {
        val action = when (panel.lowercase()) {
            "wifi" -> Settings.Panel.ACTION_WIFI
            "internet", "data" -> Settings.Panel.ACTION_INTERNET_CONNECTIVITY
            "bluetooth" -> Settings.ACTION_BLUETOOTH_SETTINGS
            "dnd" -> Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS
            "nfc" -> Settings.ACTION_NFC_SETTINGS
            else -> Settings.ACTION_SETTINGS
        }
        val intent = Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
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
        val intent = Intent(context, RareOverlayService::class.java)
        context.startService(intent)
    }
}
`,
    'app/src/main/java/com/rarespecials/companion/RareOverlayService.kt': `package ${pkg}

import android.app.Service
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.WindowManager
import android.widget.ImageButton

class RareOverlayService : Service() {
    private var wm: WindowManager? = null
    private var bubble: ImageButton? = null

    override fun onBind(intent: Intent?): IBinder? = null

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
            132, 132, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.END
            x = 40
            y = 180
        }
        bubble = ImageButton(this).apply {
            setBackgroundColor(0xFF2563EB.toInt())
            contentDescription = "Open ${appName}"
            setOnClickListener {
                val launch = Intent(this@RareOverlayService, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(launch)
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
import android.view.accessibility.AccessibilityEvent

class RareAccessibilityService : AccessibilityService() {
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Explicit user-approved accessibility hooks run here on Android.
    }

    override fun onInterrupt() {
        // Clean pause on system interrupt.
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
