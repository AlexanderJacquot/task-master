package space.solarnexus.taskmaster

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** A button of the bottom bar ("the dock"): one of the app's screens, or a pinned project. */
sealed interface DockItem {
    val key: String

    data object Today : DockItem {
        override val key = "today"
    }

    data object Inbox : DockItem {
        override val key = "inbox"
    }

    data object Plan : DockItem {
        override val key = "plan"
    }

    data object Browse : DockItem {
        override val key = "browse"
    }

    data object Notes : DockItem {
        override val key = "notes"
    }

    data object AllTasks : DockItem {
        override val key = "all"
    }

    data class Project(val id: String) : DockItem {
        override val key = "project:$id"
    }

    companion object {
        /** The screens that can go in the dock, projects aside. */
        val screens: List<DockItem> = listOf(Today, Inbox, Plan, Browse, Notes, AllTasks)

        fun parse(key: String): DockItem? =
            screens.firstOrNull { it.key == key }
                ?: key.removePrefix("project:").takeIf { key.startsWith("project:") && it.isNotEmpty() }?.let(::Project)
    }
}

/** How search lists its matches (docs/phone-features.md: the same five as the iPhone). */
enum class SearchOrder(val label: String) {
    RELEVANCE("Best match"),
    STATUS("Status"),
    DUE("Due date"),
    PRIORITY("Priority"),
    RECENT("Newest"),
}

/**
 * What the person set on this phone only (not synced): the dock, the search options and
 * whether lists show completed tasks.
 * Changes are published, so the screens follow them at once.
 */
class Prefs(private val store: SharedPreferences) {
    private val _dock = MutableStateFlow(valid(read()))

    /** The dock, in order. Browse is always in it: everything else is reached from there. */
    val dock: StateFlow<List<DockItem>> = _dock.asStateFlow()

    private val _searchOrder =
        MutableStateFlow(runCatching { SearchOrder.valueOf(store.getString(ORDER, null)!!) }.getOrDefault(SearchOrder.RELEVANCE))
    val searchOrder: StateFlow<SearchOrder> = _searchOrder.asStateFlow()

    private val _hideClosed = MutableStateFlow(store.getBoolean(HIDE_CLOSED, false))
    val hideClosed: StateFlow<Boolean> = _hideClosed.asStateFlow()

    private val _showClosed = MutableStateFlow(store.getBoolean(SHOW_CLOSED, false))

    /** Whether a project's (or tag's, or any scope's) list shows completed tasks: not until asked. */
    val showClosed: StateFlow<Boolean> = _showClosed.asStateFlow()

    val isStandard: Boolean get() = _dock.value == STANDARD
    val isFull: Boolean get() = _dock.value.size >= MAX_ITEMS

    fun add(item: DockItem) {
        if (!isFull && item !in _dock.value) save(_dock.value + item)
    }

    fun remove(item: DockItem) {
        if (item != DockItem.Browse) save(_dock.value - item)
    }

    /** Moves the item at [from] one place up (-1) or down (+1). */
    fun move(
        from: Int,
        by: Int,
    ) {
        val to = from + by
        val items = _dock.value.toMutableList()
        if (from !in items.indices || to !in items.indices) return
        items.add(to, items.removeAt(from))
        save(items)
    }

    fun reset() = save(STANDARD)

    fun setSearchOrder(order: SearchOrder) {
        _searchOrder.value = order
        store.edit().putString(ORDER, order.name).apply()
    }

    fun setHideClosed(hide: Boolean) {
        _hideClosed.value = hide
        store.edit().putBoolean(HIDE_CLOSED, hide).apply()
    }

    fun setShowClosed(show: Boolean) {
        _showClosed.value = show
        store.edit().putBoolean(SHOW_CLOSED, show).apply()
    }

    private fun read(): List<DockItem> =
        store.getString(DOCK, null)?.split(',')?.mapNotNull { DockItem.parse(it.trim()) } ?: STANDARD

    private fun save(items: List<DockItem>) {
        val kept = valid(items)
        _dock.value = kept
        store.edit().putString(DOCK, kept.joinToString(",") { it.key }).apply()
    }

    companion object {
        /** Android's bottom bar holds five; search is in the top bar, so all five are free. */
        const val MAX_ITEMS = 5
        val STANDARD: List<DockItem> =
            listOf(DockItem.Today, DockItem.Inbox, DockItem.Plan, DockItem.Browse, DockItem.Notes)

        private const val DOCK = "dock.items"
        private const val ORDER = "search.order"
        private const val HIDE_CLOSED = "search.hideClosed"
        private const val SHOW_CLOSED = "list.showClosed"

        /** No duplicates, Browse in, at most [MAX_ITEMS]. */
        fun valid(items: List<DockItem>): List<DockItem> {
            val out = items.distinct().toMutableList()
            if (DockItem.Browse !in out) out += DockItem.Browse
            while (out.size > MAX_ITEMS) out.removeAt(out.indexOfLast { it != DockItem.Browse })
            return out
        }

        fun open(context: Context) = Prefs(context.getSharedPreferences("taskmaster", Context.MODE_PRIVATE))
    }
}
