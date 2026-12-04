package app.floatphone.shell

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject

/**
 * 通知使用权服务：给媒体控制提供通知使用权，并在用户明确选择某个 App 后读取通知。
 * 默认关闭、默认不读取任何应用；每条通知只按白名单要求读取“有通知/发送者/正文”之一。
 * 原始事件最多保留 30 条在应用私有存储，不上传、不写系统备份。
 */
class MediaControlListenerService : NotificationListenerService() {
    companion object {
        private const val PREFS = "notification_perception"
        private const val QUEUE_KEY = "pending_events"
        private const val ENABLED_KEY = "enabled"
        private const val AI_REACTION_KEY = "use_ai_reaction"
        private const val BACKGROUND_KEY = "when_background"
        private const val RULES_KEY = "rules"
        private const val MAX_QUEUE = 30

        @Volatile private var instance: MediaControlListenerService? = null
        fun current(): MediaControlListenerService? = instance
        fun tokenFor(context: Context): ComponentName = ComponentName(context, MediaControlListenerService::class.java)

        fun isAccessGranted(context: Context): Boolean {
            val enabled = android.provider.Settings.Secure.getString(
                context.contentResolver,
                // The key is not exposed as a public SDK constant on all
                // Android API levels, but the secure setting name is stable.
                "enabled_notification_listeners",
            ).orEmpty()
            return enabled.split(':').any { it.equals(tokenFor(context).flattenToString(), ignoreCase = true) }
        }

        fun configure(context: Context, json: String): Boolean = runCatching {
            val input = JSONObject(json)
            val rules = input.optJSONArray("rules") ?: JSONArray()
            val cleaned = JSONArray()
            for (i in 0 until rules.length()) {
                val rule = rules.optJSONObject(i) ?: continue
                val pkg = rule.optString("package").trim()
                if (pkg.isBlank() || pkg.length > 200) continue
                val mode = when (rule.optString("mode")) {
                    "sender", "content" -> rule.optString("mode")
                    else -> "existence"
                }
                cleaned.put(JSONObject().put("package", pkg).put("label", rule.optString("label").take(120)).put("mode", mode))
            }
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putBoolean(ENABLED_KEY, input.optBoolean("enabled", false))
                .putBoolean(AI_REACTION_KEY, input.optBoolean("useAiReaction", true))
                .putBoolean(BACKGROUND_KEY, input.optBoolean("whenBackground", true))
                .putString(RULES_KEY, cleaned.toString())
                .apply()
            true
        }.getOrDefault(false)

        fun pending(context: Context): String = runCatching {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(QUEUE_KEY, "[]") ?: "[]"
        }.getOrDefault("[]")

        fun acknowledge(context: Context, idsJson: String): Boolean = runCatching {
            val ids = JSONArray(idsJson)
            val remove = mutableSetOf<String>()
            for (i in 0 until ids.length()) remove.add(ids.optString(i))
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val queue = JSONArray(prefs.getString(QUEUE_KEY, "[]") ?: "[]")
            val kept = JSONArray()
            for (i in 0 until queue.length()) {
                val event = queue.optJSONObject(i) ?: continue
                if (!remove.contains(event.optString("id"))) kept.put(event)
            }
            prefs.edit().putString(QUEUE_KEY, kept.toString()).apply()
            true
        }.getOrDefault(false)

        fun capabilitiesJson(context: Context): String = JSONObject()
            .put("supported", true)
            .put("accessGranted", isAccessGranted(context))
            .put("enabled", context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(ENABLED_KEY, false))
            .toString()

        fun useAiReaction(context: Context): Boolean = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(AI_REACTION_KEY, true)

        private fun matchRule(context: Context, packageName: String): JSONObject? = runCatching {
            val all = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(RULES_KEY, "[]") ?: "[]")
            for (i in 0 until all.length()) {
                val rule = all.optJSONObject(i) ?: continue
                if (rule.optString("package") == packageName) return@runCatching rule
            }
            null
        }.getOrNull()

        private fun enqueue(context: Context, event: JSONObject) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val queue = runCatching { JSONArray(prefs.getString(QUEUE_KEY, "[]") ?: "[]") }.getOrDefault(JSONArray())
            val id = event.optString("id")
            for (i in 0 until queue.length()) if (queue.optJSONObject(i)?.optString("id") == id) return
            queue.put(event)
            val bounded = JSONArray()
            for (i in (queue.length() - MAX_QUEUE).coerceAtLeast(0) until queue.length()) bounded.put(queue.getJSONObject(i))
            prefs.edit().putString(QUEUE_KEY, bounded.toString()).apply()
        }
    }

    override fun onListenerConnected() { instance = this }

    override fun onListenerDisconnected() {
        if (instance === this) instance = null
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val posted = sbn ?: return
        val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(ENABLED_KEY, false) || posted.packageName == packageName) return
        val notification = posted.notification ?: return
        if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0 || (notification.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
        val rule = matchRule(this, posted.packageName) ?: return
        val mode = rule.optString("mode", "existence")
        val title = notification.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = (notification.extras?.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: notification.extras?.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
        val label = rule.optString("label").ifBlank {
            runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(posted.packageName, 0)).toString() }.getOrDefault(posted.packageName)
        }
        val event = JSONObject()
            .put("id", "notification_${posted.postTime}_${posted.key.hashCode()}")
            .put("package", posted.packageName)
            .put("appLabel", label)
            .put("mode", mode)
            .put("title", if (mode == "existence") "" else title.take(300))
            .put("text", if (mode == "content") text.take(1200) else "")
            .put("postedAt", posted.postTime)
        enqueue(this, event)
        if (MainActivity.isForeground || prefs.getBoolean(BACKGROUND_KEY, true)) {
            ShellBus.dispatchOverlayEvent("notificationPerception", JSONObject()
                .put("notificationId", event.optString("id"))
                .put("notificationPackage", event.optString("package"))
                .put("notificationAppLabel", event.optString("appLabel"))
                .put("notificationMode", event.optString("mode"))
                .put("notificationTitle", event.optString("title"))
                .put("notificationText", event.optString("text"))
                .put("notificationPostedAt", event.optLong("postedAt")))
        }
    }
}
