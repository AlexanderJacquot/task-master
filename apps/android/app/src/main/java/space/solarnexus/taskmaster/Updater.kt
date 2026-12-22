package space.solarnexus.taskmaster

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * The sideloaded app's updates (ADR 053): every release publishes `android.json` beside
 * the signed APK. The app reads it at launch and from Settings, downloads a newer APK,
 * checks its hash and hands it to Android's installer, which asks the user to confirm.
 * Android installs it over this one only when it is signed with the same key.
 */
object Updater {
    /** Release builds read the latest release; a fork publishes its own (docs/release.md). */
    const val MANIFEST =
        "https://github.com/AlexanderJacquot/task-master/releases/latest/download/android.json"

    /** What the newest release offers. */
    data class Release(
        val version: String,
        val versionCode: Long,
        val url: String,
        val sha256: String,
        val notes: String?,
    )

    sealed interface State {
        data object Idle : State

        data object Checking : State

        data object UpToDate : State

        data class Available(val release: Release) : State

        data class Downloading(val release: Release, val fraction: Float) : State

        /** Android's installer has the APK; the user confirms there. */
        data object Installing : State

        data class Failed(val message: String) : State
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state.asStateFlow()

    /** Only the release build updates itself; a debug build is installed with adb. */
    val enabled: Boolean get() = !BuildConfig.DEBUG

    suspend fun check(): State {
        if (!enabled) return State.Idle.also { _state.value = it }
        _state.value = State.Checking
        val next =
            try {
                val release = withContext(Dispatchers.IO) { fetch() }
                if (release.versionCode > BuildConfig.VERSION_CODE) State.Available(release) else State.UpToDate
            } catch (e: Exception) {
                State.Failed("Could not check for updates: ${e.message ?: e}")
            }
        _state.value = next
        return next
    }

    /** Whether Android lets this app install packages (the user allows it once). */
    fun canInstall(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()

    /** The settings page where the user allows this app to install updates. */
    fun allowInstallsIntent(context: Context): Intent =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))

    suspend fun install(context: Context, release: Release) {
        try {
            val apk = withContext(Dispatchers.IO) { download(context, release) }
            withContext(Dispatchers.IO) { commit(context, apk) }
            _state.value = State.Installing
        } catch (e: Exception) {
            _state.value = State.Failed("The update failed: ${e.message ?: e}")
        }
    }

    internal fun failed(message: String) {
        _state.value = State.Failed(message)
    }

    private fun fetch(): Release {
        val connection = URL(MANIFEST).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        try {
            when (connection.responseCode) {
                200 -> {}
                // The latest release has no android.json: no Android build was published with it.
                404 -> error("the latest release has no Android build yet")
                else -> error("the release server answered ${connection.responseCode}")
            }
            return parse(connection.inputStream.bufferedReader().readText())
        } finally {
            connection.disconnect()
        }
    }

    fun parse(json: String): Release {
        val o = JSONObject(json)
        return Release(
            version = o.getString("version"),
            versionCode = o.getLong("versionCode"),
            url = o.getString("url"),
            sha256 = o.getString("sha256").lowercase(),
            notes = o.optString("notes").takeIf { it.isNotBlank() },
        )
    }

    private fun download(context: Context, release: Release): File {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, "task-master-${release.version}.apk")
        val digest = MessageDigest.getInstance("SHA-256")
        val connection = URL(release.url).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 60_000
        try {
            if (connection.responseCode != 200) error("the download answered ${connection.responseCode}")
            val total = connection.contentLengthLong.takeIf { it > 0 }
            var read = 0L
            connection.inputStream.use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        output.write(buffer, 0, n)
                        digest.update(buffer, 0, n)
                        read += n
                        if (total != null) _state.value = State.Downloading(release, read.toFloat() / total)
                    }
                }
            }
        } finally {
            connection.disconnect()
        }
        val hash = digest.digest().joinToString("") { "%02x".format(it) }
        if (hash != release.sha256) {
            file.delete()
            error("the download does not match the release (its checksum differs)")
        }
        return file
    }

    private fun commit(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("task-master.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val status =
                PendingIntent.getBroadcast(
                    context,
                    id,
                    Intent(context, UpdateReceiver::class.java),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                )
            session.commit(status.intentSender)
        }
    }
}

/** Android's installer reports here: it may need the user to confirm first. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Unit
            else ->
                Updater.failed(
                    intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Android refused the update",
                )
        }
    }
}
