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
                Block.Item("•", "one", 0, null, 4),
                Block.Item("•", "nested", 1, null, 5),
                Block.Item("1.", "numbered", 0, null, 6),
                Block.Item("•", "done", 0, true, 7),
                Block.Item("•", "open", 0, false, 8),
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
    fun embedsAndCheckboxToggles() {
        assertEquals(listOf(Block.Embed("abc", "photo.jpg")), parseMarkdown("![photo.jpg](attachment:abc)"))
        val text = "- [ ] milk\n- [x] bread"
        assertEquals("- [x] milk\n- [x] bread", toggleCheckbox(text, 0, true))
        assertEquals("- [ ] milk\n- [ ] bread", toggleCheckbox(text, 1, false))
        assertEquals(text, toggleCheckbox(text, 9, true))
    }

    @Test
    fun unclosedFenceRunsToTheEnd() {
        assertEquals(listOf(Block.Code("x\ny")), parseMarkdown("```\nx\ny"))
    }
}
