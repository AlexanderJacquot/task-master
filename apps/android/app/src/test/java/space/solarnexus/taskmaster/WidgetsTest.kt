package space.solarnexus.taskmaster

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import uniffi.taskmaster_mobile.Scope

class WidgetsTest {
    @Test
    fun listKeysAreTheIphones() {
        assertEquals(Scope.Inbox, Widgets.scopeOf("inbox"))
        assertEquals(Scope.Today, Widgets.scopeOf("today"))
        assertEquals(Scope.All, Widgets.scopeOf("all"))
        assertEquals(Scope.Project("p1"), Widgets.scopeOf("project:p1"))
        assertEquals(Scope.Epic("e1"), Widgets.scopeOf("epic:e1"))
        assertEquals(Scope.Tag("t1"), Widgets.scopeOf("tag:t1"))
        assertEquals(Scope.View("v1"), Widgets.scopeOf("view:v1"))
    }

    @Test
    fun aBrokenKeyIsNoList() {
        assertNull(Widgets.scopeOf("project:"))
        assertNull(Widgets.scopeOf("folder:x"))
        assertNull(Widgets.scopeOf(""))
    }
}
