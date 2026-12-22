package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import uniffi.taskmaster_mobile.NoteLink
import uniffi.taskmaster_mobile.Stage

/** One block of a markdown text, as far as the phone draws it. */
sealed interface Block {
    data class Heading(val level: Int, val text: String) : Block

    data class Paragraph(val text: String) : Block

    /** A list item; [line] is its line in the text, so a tapped checkbox can be rewritten there. */
    data class Item(val marker: String, val text: String, val depth: Int, val checked: Boolean?, val line: Int = -1) : Block

    /** A file put in the text (`![name](attachment:<id>)`), on a line of its own. */
    data class Embed(val id: String, val name: String) : Block

    data class Quote(val text: String) : Block

    data class Code(val text: String) : Block

    data object Rule : Block
}

private val bullet = Regex("""^(\s*)([-*+]|\d+[.)])\s+(\[( |x|X)]\s+)?(.*)$""")
private val heading = Regex("""^(#{1,6})\s+(.*)$""")
private val embed = Regex("""^!\[([^\]]*)]\(attachment:([^)\s]+)\)$""")

/**
 * Splits markdown into blocks: headings, paragraphs, list items (with task boxes), quotes,
 * fenced code and rules. Tables and HTML are shown as text.
 */
fun parseMarkdown(text: String): List<Block> {
    val out = mutableListOf<Block>()
    val paragraph = StringBuilder()
    fun flush() {
        if (paragraph.isNotBlank()) out += Block.Paragraph(paragraph.toString().trim())
        paragraph.clear()
    }
    val lines = text.replace("\r\n", "\n").lines()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()
        when {
            trimmed.startsWith("```") -> {
                flush()
                val code = StringBuilder()
                i++
                while (i < lines.size && !lines[i].trim().startsWith("```")) {
                    code.appendLine(lines[i])
                    i++
                }
                out += Block.Code(code.toString().trimEnd())
            }
            trimmed.isEmpty() -> flush()
            trimmed.matches(Regex("""^([-*_])(\s*\1){2,}$""")) -> {
                flush()
                out += Block.Rule
            }
            embed.matches(trimmed) -> {
                flush()
                val m = embed.find(trimmed)!!
                out += Block.Embed(m.groupValues[2], m.groupValues[1])
            }
            heading.matches(trimmed) -> {
                flush()
                val m = heading.find(trimmed)!!
                out += Block.Heading(m.groupValues[1].length, m.groupValues[2])
            }
            trimmed.startsWith(">") -> {
                flush()
                out += Block.Quote(trimmed.removePrefix(">").trim())
            }
            bullet.matches(line) -> {
                flush()
                val m = bullet.find(line)!!
                val box = m.groupValues[4]
                val marker = m.groupValues[2].let { if (it.first().isDigit()) it else "•" }
                out +=
                    Block.Item(
                        marker = marker,
                        text = m.groupValues[5],
                        depth = m.groupValues[1].length / 2,
                        checked = if (m.groupValues[3].isEmpty()) null else box.equals("x", ignoreCase = true),
                        line = i,
                    )
            }
            else -> {
                if (paragraph.isNotEmpty()) paragraph.append(' ')
                paragraph.append(trimmed)
            }
        }
        i++
    }
    flush()
    return out
}

/** The text with the checkbox on [line] ticked or cleared. */
fun toggleCheckbox(
    text: String,
    line: Int,
    checked: Boolean,
): String {
    val lines = text.replace("\r\n", "\n").split("\n").toMutableList()
    if (line !in lines.indices) return text
    lines[line] = lines[line].replaceFirst(Regex("""\[( |x|X)]"""), if (checked) "[x]" else "[ ]")
    return lines.joinToString("\n")
}

/** How a link of the app's own reads: a task's live title with its state, a project's name. */
private fun linkLabel(
    link: NoteLink?,
    fallback: String,
): String {
    if (link == null) return fallback
    val mark =
        when (link.stage) {
            Stage.DONE, Stage.CANCELLED -> "✓ "
            Stage.IN_PROGRESS -> "● "
            null -> ""
            else -> "○ "
        }
    return mark + link.title
}

/** Bold, italic, inline code, strike-through and links within a line. */
@Composable
fun inline(
    text: String,
    links: Map<String, NoteLink> = emptyMap(),
    onLink: ((String) -> Unit)? = null,
): AnnotatedString {
    val c = Theme.colors
    return buildAnnotatedString {
        var i = 0
        while (i < text.length) {
            val rest = text.substring(i)
            val link = Regex("""^\[([^\]]+)]\(([^)\s]+)\)""").find(rest)
            when {
                rest.startsWith("**") && rest.indexOf("**", 2) > 2 -> {
                    val end = rest.indexOf("**", 2)
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(rest.substring(2, end)) }
                    i += end + 2
                }
                rest.startsWith("~~") && rest.indexOf("~~", 2) > 2 -> {
                    val end = rest.indexOf("~~", 2)
                    withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { append(rest.substring(2, end)) }
                    i += end + 2
                }
                rest.startsWith("`") && rest.indexOf('`', 1) > 1 -> {
                    val end = rest.indexOf('`', 1)
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = c.fill)) { append(rest.substring(1, end)) }
                    i += end + 1
                }
                (rest.startsWith("*") || rest.startsWith("_")) && rest.length > 2 && rest.indexOf(rest[0], 1) > 1 -> {
                    val end = rest.indexOf(rest[0], 1)
                    withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(rest.substring(1, end)) }
                    i += end + 1
                }
                link != null -> {
                    val url = link.groupValues[2]
                    // task: and project: links are the app's own; others open in the browser.
                    val style = TextLinkStyles(SpanStyle(color = c.accentText))
                    if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:")) {
                        withLink(LinkAnnotation.Url(url, style)) { append(link.groupValues[1]) }
                    } else if (onLink != null) {
                        withLink(LinkAnnotation.Clickable(url, style) { onLink(url) }) {
                            append(linkLabel(links[url], link.groupValues[1]))
                        }
                    } else {
                        withStyle(SpanStyle(color = c.accentText)) { append(linkLabel(links[url], link.groupValues[1])) }
                    }
                    i += link.value.length
                }
                else -> {
                    append(text[i])
                    i++
                }
            }
        }
    }
}

/**
 * A markdown text, drawn block by block. With [onToggle], checklists can be ticked; with
 * [onLink], `task:`, `project:` and `attachment:` links open (showing [links]' live titles).
 */
@Composable
fun Markdown(
    text: String,
    modifier: Modifier = Modifier,
    links: Map<String, NoteLink> = emptyMap(),
    onLink: ((String) -> Unit)? = null,
    onToggle: ((line: Int, checked: Boolean) -> Unit)? = null,
) {
    val c = Theme.colors
    val type = MaterialTheme.typography
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (block in parseMarkdown(text)) {
            when (block) {
                is Block.Heading ->
                    Text(
                        inline(block.text, links, onLink),
                        style = if (block.level <= 1) type.titleLarge else if (block.level == 2) type.titleMedium else type.titleSmall,
                        color = c.ink,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                is Block.Paragraph -> Text(inline(block.text, links, onLink), style = type.bodyLarge, color = c.ink)
                is Block.Item ->
                    Row(Modifier.padding(start = 16.dp * block.depth), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val box = block.checked
                        Text(
                            when (box) {
                                true -> "☑"
                                false -> "☐"
                                null -> block.marker
                            },
                            style = type.bodyLarge,
                            color = if (box != null && onToggle != null) c.accentText else c.ink2,
                            modifier =
                                Modifier.width(22.dp).then(
                                    if (box != null && onToggle != null) {
                                        Modifier.clickable { onToggle(block.line, !box) }
                                    } else {
                                        Modifier
                                    },
                                ),
                        )
                        Text(
                            inline(block.text, links, onLink),
                            style = type.bodyLarge,
                            color = if (block.checked == true) c.ink2 else c.ink,
                            textDecoration = if (block.checked == true) TextDecoration.LineThrough else null,
                        )
                    }
                is Block.Quote ->
                    Text(
                        inline(block.text, links, onLink),
                        style = type.bodyLarge,
                        color = c.ink2,
                        fontStyle = FontStyle.Italic,
                        modifier = Modifier.padding(start = 12.dp),
                    )
                is Block.Code ->
                    Text(
                        block.text,
                        style = type.bodyMedium,
                        fontFamily = FontFamily.Monospace,
                        color = c.ink,
                        modifier = Modifier.fillMaxWidth().background(c.fill, RoundedCornerShape(8.dp)).padding(10.dp),
                    )
                Block.Rule -> HorizontalDivider(color = c.line, modifier = Modifier.padding(vertical = 6.dp))
                is Block.Embed ->
                    Text(
                        "📎 " + block.name.ifBlank { "File" },
                        style = type.bodyMedium,
                        color = c.accentText,
                        modifier =
                            Modifier
                                .background(c.fill, RoundedCornerShape(8.dp))
                                .clickable(enabled = onLink != null) { onLink?.invoke("attachment:${block.id}") }
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                    )
            }
        }
    }
}
