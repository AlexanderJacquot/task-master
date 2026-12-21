package space.solarnexus.taskmaster

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import java.io.File

/** Attachments in and out of the app: open one in another app, attach a picked file. */
object Attachments {
    /**
     * Opens an attachment in the app Android picks for its type, downloading it first when
     * it is not on the phone yet (network). Returns a sentence when that failed.
     */
    suspend fun open(
        context: Context,
        session: Session,
        id: String,
    ): String? {
        return try {
            var file = session.io { attachment(id) }
            if (!file.onDevice) {
                val found = session.io { fetchAttachment(id) }
                if (!found) return "The server does not have this file yet; try again after the next sync."
                file = session.io { attachment(id) }
            }
            // The content is named by its hash; the other app sees a copy under its own name.
            val dir = File(context.cacheDir, "open").apply { mkdirs() }
            val copy = File(dir, file.name.ifBlank { "attachment" })
            File(file.path).copyTo(copy, overwrite = true)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", copy)
            val intent =
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, file.mime)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(Intent.createChooser(intent, file.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            null
        } catch (e: ActivityNotFoundException) {
            "No app on this phone opens this kind of file."
        } catch (e: Exception) {
            describe(e)
        }
    }

    /**
     * Copies a file the user picked or shared (a content URI) to the cache under its own
     * name, in a folder of its own (two shared photos are often both "image.jpg"), so the
     * core can store it. The caller throws it away with [discard].
     */
    fun copyIn(
        context: Context,
        uri: Uri,
    ): Pair<File, String> {
        val name =
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            } ?: uri.lastPathSegment ?: "file"
        val dir = File(context.cacheDir, "incoming/${java.util.UUID.randomUUID()}").apply { mkdirs() }
        val file = File(dir, name.replace('/', '_'))
        context.contentResolver.openInputStream(uri)!!.use { input -> file.outputStream().use { input.copyTo(it) } }
        return file to name
    }

    /** Deletes a file [copyIn] made, and its folder. */
    fun discard(file: File) {
        file.delete()
        file.parentFile?.delete()
    }
}
