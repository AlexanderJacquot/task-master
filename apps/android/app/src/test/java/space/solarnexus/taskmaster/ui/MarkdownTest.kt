package space.solarnexus.taskmaster.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class MarkdownTest {
    @Test
    fun splitsBlocks() {
        val text =
            """
            # Title
            First line
            joined line

            - one
              - nested
            1. numbered
            - [x] done
            - [ ] open
            > quoted
            ---
            ```
            let x = 1
            ```
            """.trimIndent()
        assertEquals(
            listOf(
                Block.Heading(1, "Title"),
                Block.Paragraph("First line joined line"),
                Block.Item("•", "one", 0, null),
                Block.Item("•", "nested", 1, null),
                Block.Item("1.", "numbered", 0, null),
                Block.Item("•", "done", 0, true),
                Block.Item("•", "open", 0, false),
                Block.Quote("quoted"),
                Block.Rule,
                Block.Code("let x = 1"),
            ),
            parseMarkdown(text),
        )
    }

    @Test
    fun keepsWindowsLineEndingsAndBlankText() {
        assertEquals(listOf(Block.Paragraph("a b")), parseMarkdown("a\r\nb"))
        assertEquals(emptyList<Block>(), parseMarkdown("\n\n"))
    }

    @Test
    fun unclosedFenceRunsToTheEnd() {
        assertEquals(listOf(Block.Code("x\ny")), parseMarkdown("```\nx\ny"))
    }
}
