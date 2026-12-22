package space.solarnexus.taskmaster

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

class SharedTest {
    @Test
    fun aBrowserLinkTakesThePageTitle() {
        val s = Shared.read("Rust 2027 edition", "https://blog.rust-lang.org/2027/edition", emptyList())
        assertEquals("Rust 2027 edition", s.title)
        assertEquals("https://blog.rust-lang.org/2027/edition", s.link)
        assertEquals("", s.text)
        assertEquals("https://blog.rust-lang.org/2027/edition", s.description)
    }

    @Test
    fun aBareLinkIsNamedByItsHost() {
        val s = Shared.read(null, "https://example.com/a/b", emptyList())
        assertEquals("example.com", s.title)
    }

    @Test
    fun textWithALinkKeepsBoth() {
        val s = Shared.read(null, "Read this before Friday\nhttps://example.com/x.", emptyList())
        assertEquals("Read this before Friday", s.title)
        assertEquals("https://example.com/x", s.link)
        assertEquals("https://example.com/x\n\nRead this before Friday\nhttps://example.com/x.", s.description)
    }

    @Test
    fun textIsNotCaptureSyntax() {
        val s = Shared.read(null, "Call #42 @noon", emptyList())
        assertEquals("Call #42 @noon", s.title)
        assertNull(s.link)
        assertEquals("Call #42 @noon", s.description)
    }

    @Test
    fun imagesAloneArePhotosAndCapped() {
        val files = (1..7).map { File("img$it.jpg") }
        val s = Shared.read(null, null, files)
        assertEquals("Photo", s.title)
        assertEquals(Shared.MAX_IMAGES, s.images.size)
        assertEquals("", s.description)
    }
}
