package dev.pagerless.core

import java.io.File

/**
 * The offline queue, persisted to one file in the app's private storage so events survive a
 * restart or a crash. At most [maxEvents] events and [maxBytes] of JSON; when full the oldest event
 * goes and [dropped] counts it (sent as tag `dropped` on the next event, then reset).
 *
 * Every write replaces the file atomically (temp file + rename). Not for the main thread.
 */
class EventQueue(
    private val file: File,
    private val maxEvents: Int = 200,
    private val maxBytes: Int = 512 * 1024,
) {
    private class Entry(val event: Event, val json: String) {
        val bytes: Int = json.toByteArray(Charsets.UTF_8).size
    }

    private val entries = ArrayList<Entry>()
    private var droppedCount = 0
    private var bytes = 0

    init {
        load()
    }

    val size: Int @Synchronized get() = entries.size
    val totalBytes: Int @Synchronized get() = bytes
    val dropped: Int @Synchronized get() = droppedCount

    @Synchronized
    fun add(event: Event) {
        val e = Entry(event, event.toJson())
        if (e.bytes > maxBytes) {
            droppedCount++
            save()
            return
        }
        entries.add(e)
        bytes += e.bytes
        while (entries.size > maxEvents || bytes > maxBytes) {
            bytes -= entries.removeAt(0).bytes
            droppedCount++
        }
        save()
    }

    /** The oldest events that fit one request: ≤ [maxCount] events and ≤ [maxBodyBytes] of body. */
    @Synchronized
    fun peek(maxCount: Int = Limits.BATCH_EVENTS, maxBodyBytes: Int = Limits.BATCH_BYTES): List<Event> {
        val out = ArrayList<Event>()
        var size = BODY_OVERHEAD
        for (e in entries) {
            if (out.size >= maxCount) break
            if (out.isNotEmpty() && size + e.bytes + 1 > maxBodyBytes) break
            out.add(e.event)
            size += e.bytes + 1
        }
        return out
    }

    /** Removes the events with these ids (after a send settled them). */
    @Synchronized
    fun remove(ids: Collection<String>) {
        if (ids.isEmpty()) return
        val set = ids.toHashSet()
        val it = entries.iterator()
        while (it.hasNext()) {
            val e = it.next()
            if (e.event.id in set) {
                bytes -= e.bytes
                it.remove()
            }
        }
        save()
    }

    /** Counts events the server refused (other 4xx) as dropped. */
    @Synchronized
    fun addDropped(n: Int) {
        if (n <= 0) return
        droppedCount += n
        save()
    }

    @Synchronized
    fun resetDropped(by: Int) {
        droppedCount = maxOf(0, droppedCount - by)
        save()
    }

    @Synchronized
    fun clear() {
        entries.clear()
        bytes = 0
        droppedCount = 0
        file.delete()
    }

    private fun load() {
        val text = try {
            if (!file.exists()) return
            file.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            return
        }
        val root = try {
            Json.decode(text) as? Map<*, *>
        } catch (_: JsonException) {
            null
        } ?: return
        droppedCount = (root["dropped"] as? Number)?.toInt() ?: 0
        for (raw in root["events"] as? List<*> ?: emptyList<Any?>()) {
            val ev = Event.fromMap(raw) ?: continue
            val e = Entry(ev, ev.toJson())
            entries.add(e)
            bytes += e.bytes
        }
        while (entries.size > maxEvents || bytes > maxBytes) {
            bytes -= entries.removeAt(0).bytes
            droppedCount++
        }
    }

    private fun save() {
        try {
            if (entries.isEmpty() && droppedCount == 0) {
                file.delete()
                return
            }
            file.parentFile?.mkdirs()
            val sb = StringBuilder(bytes + 64)
            sb.append("{\"dropped\":").append(droppedCount).append(",\"events\":[")
            entries.forEachIndexed { i, e ->
                if (i > 0) sb.append(',')
                sb.append(e.json)
            }
            sb.append("]}")
            writeAtomically(file, sb.toString())
        } catch (_: Exception) {
            // Storage full or gone: the events stay in memory and go out with the next flush.
        }
    }

    companion object {
        /** `{"events":[` + `]}`. */
        const val BODY_OVERHEAD = 13
    }
}

internal fun writeAtomically(file: File, text: String) {
    val tmp = File(file.parentFile, file.name + ".tmp")
    tmp.writeText(text, Charsets.UTF_8)
    if (!tmp.renameTo(file)) {
        file.delete()
        if (!tmp.renameTo(file)) {
            tmp.delete()
            throw java.io.IOException("could not replace ${file.name}")
        }
    }
}
