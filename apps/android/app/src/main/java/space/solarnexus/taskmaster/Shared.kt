package space.solarnexus.taskmaster

import java.io.File
import java.net.URI

/**
 * What another app shared, as the iPhone's share extension reads it: the first web link,
 * the text around it, and image files already copied into the app's cache (the sharing
 * app's grant to read them ends with the share). The task's title is editable before
 * adding; the link and the text make its description, the images its files.
 */
data class Shared(
    val title: String,
    val link: String?,
    val text: String,
    val images: List<File>,
) {
    /** The link, then the text, as the task's description. */
    val description: String
        get() =
            when {
                link == null -> text
                text.isEmpty() -> link
                else -> "$link\n\n$text"
            }

    companion object {
        /** At most this many images, as on the iPhone. */
        const val MAX_IMAGES = 5

        private val web = Regex("""https?://\S+""")

        /**
         * Reads a share: [subject] is the page title some apps send with a link, [text]
         * the shared text (often just the link).
         */
        fun read(
            subject: String?,
            text: String?,
            images: List<File>,
        ): Shared {
            val all = text.orEmpty().trim()
            val link = web.find(all)?.value?.trimEnd('.', ',', ')', ';')
            // A text that is only the link adds nothing to the description.
            val rest = if (link != null && all == link) "" else all
            val title =
                subject?.trim()?.takeIf { it.isNotEmpty() }
                    ?: rest.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && it != link }
                    ?: link?.let { host(it) }
                    ?: if (images.isNotEmpty()) "Photo" else ""
            return Shared(title, link, rest, images.take(MAX_IMAGES))
        }

        private fun host(link: String): String? = runCatching { URI(link).host }.getOrNull()
    }
}
