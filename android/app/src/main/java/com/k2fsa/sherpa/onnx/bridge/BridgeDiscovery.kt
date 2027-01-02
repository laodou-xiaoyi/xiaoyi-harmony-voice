package com.k2fsa.sherpa.onnx.bridge

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

/**
 * 门 3：安卓端自动发现与切换契约的纯 JVM 核心（与鸿蒙 BridgeDiscovery.ets 行为一致）。
 * 单次 HttpsURLConnection：自定义 CA 信任根 + 系统主机名/IP SAN 校验 + SPKI pin + health 内容。
 */
object BridgeDiscovery {
    const val PROTOCOL = "xiaoyi.voice.discovery"
    const val SERVICE = "xiaoyi-voice-bridge"
    const val DISCOVERY_PORT = 17892
    const val BRIDGE_PORT = 17891
    const val SPKI_PIN = "m9xTsOa846pcq3PsWNhvjjlu2a8Ow5XWWPo+T4IMAEY="
    const val DISCOVERY_TIMEOUT_MS = 2000
    const val MAX_CANDIDATES = 8
    val RESPONSE_FIELDS = listOf("protocol", "version", "type", "service", "requestId", "bridgePort", "addresses")
    val KNOWN_IPS = listOf("192.168.1.45", "192.168.31.64")
        private val REQUEST_ID = Regex("^[A-Za-z0-9_-]{16,64}$")
        private val IPV4 = Regex("^((25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$")
        private val OCTETS = compareBy<String>({ it.split(".")[0].toInt() }, { it.split(".")[1].toInt() }, { it.split(".")[2].toInt() }, { it.split(".")[3].toInt() })

    fun isRfc1918(ip: String?): Boolean {
        if (ip == null || !IPV4.matches(ip)) return false
        val p = ip.split(".").map { it.toInt() }
        return p[0] == 10 || (p[0] == 172 && p[1] in 16..31) || (p[0] == 192 && p[1] == 168)
    }

    fun sortIps(ips: List<String?>): List<String> =
        ips.filter { isRfc1918(it) }.map { it!! }.distinct().sortedWith(OCTETS)

    /** 严格 Schema 解析 UDP 发现回复，拒绝伪造、缺字段或多余字段。 */
    fun parseResponse(raw: String, expectedRequestId: String): ParsedResponse {
        val obj = try { JSONObject(raw) } catch (e: Throwable) { return ParsedResponse(false, null, emptyList(), "json") }
        val keys = obj.keys().asSequence().toList()
        if (keys.size != RESPONSE_FIELDS.size || keys.any { it !in RESPONSE_FIELDS }) return ParsedResponse(false, null, emptyList(), "schema")
        if (obj.optString("protocol") != PROTOCOL || obj.optInt("version", -1) != 1 ||
            obj.optString("type") != "response" || obj.optString("service") != SERVICE) return ParsedResponse(false, null, emptyList(), "fields")
        val rid = obj.optString("requestId")
        if (!REQUEST_ID.matches(rid) || rid != expectedRequestId) return ParsedResponse(false, null, emptyList(), "requestId")
        val port = obj.optInt("bridgePort", -1)
        if (port < 1 || port > 65535 || port != BRIDGE_PORT) return ParsedResponse(false, null, emptyList(), "port")
        val arr = obj.optJSONArray("addresses") ?: return ParsedResponse(false, null, emptyList(), "addresses")
        if (arr.length() > MAX_CANDIDATES) return ParsedResponse(false, null, emptyList(), "addresses")
        val ips = ArrayList<String>()
        for (i in 0 until arr.length()) ips.add(arr.optString(i))
        return ParsedResponse(true, port, sortIps(ips).take(MAX_CANDIDATES), "")
    }

    fun isXiaoyiHealth(payload: JSONObject?): Boolean {
        if (payload == null) return false
        if (!payload.optBoolean("ok", false)) return false
        if (!payload.optBoolean("standalone", false)) return false
        val version = payload.optString("version")
        if (version.isEmpty()) return false
        if (payload.optInt("profiles", -1) != 7) return false
        return payload.optJSONObject("metrics") != null
    }

    fun orderedCandidates(manualIp: String?, savedIp: String?, knownIps: List<String>, discoveredIps: List<String>): List<String> {
        val out = LinkedHashSet<String>()
        for (ip in listOfNotNull(manualIp, savedIp) + knownIps + discoveredIps) {
            if (isRfc1918(ip) && out.size < MAX_CANDIDATES) out.add(ip)
        }
        return out.toList()
    }

    /** 纯 Kotlin RFC 4648 标准 Base64（带 = 填充）；android.util.Base64 是 API 26 而 minSdk 24，不能用。 */
    fun base64Encode(data: ByteArray): String {
        val table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        val sb = StringBuilder((data.size + 2) / 3 * 4)
        var i = 0
        while (i < data.size) {
            val b0 = data[i].toInt() and 0xff
            val b1 = if (i + 1 < data.size) data[i + 1].toInt() and 0xff else 0
            val b2 = if (i + 2 < data.size) data[i + 2].toInt() and 0xff else 0
            sb.append(table[b0 ushr 2])
            sb.append(table[((b0 and 0x03) shl 4) or (b1 ushr 4)])
            sb.append(if (i + 1 < data.size) table[((b1 and 0x0f) shl 2) or (b2 ushr 6)] else '=')
            sb.append(if (i + 2 < data.size) table[b2 and 0x3f] else '=')
            i += 3
        }
        return sb.toString()
    }

    fun spkiSha256(cert: X509Certificate): String =
        base64Encode(MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded))

    fun certCoversIp(cert: X509Certificate, ip: String): Boolean {
        val sans = cert.subjectAlternativeNames ?: return false
        for (entry in sans) {
            if (entry.size >= 2 && entry[0] == 7 && entry[1].toString() == ip) return true
        }
        return false
    }

    /** 只信任由本地根证书签发的服务器证书：主机名校验使用系统默认（含 IP SAN），CA 由自定义信任库固定。 */
    fun pinnedSslFactory(caPem: String): javax.net.ssl.SSLSocketFactory {
        val cf = CertificateFactory.getInstance("X.509")
        val ca = cf.generateCertificate(ByteArrayInputStream(caPem.toByteArray(Charsets.UTF_8)))
        val ks = KeyStore.getInstance(KeyStore.getDefaultType())
        ks.load(null, null)
        ks.setCertificateEntry("xiaoyi-bridge", ca)
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        tmf.init(ks)
        val ctx = SSLContext.getInstance("TLS")
        ctx.init(null, tmf.trustManagers, null)
        return ctx.socketFactory
    }

    /**
     * 单次受控 HTTPS 请求：用内置 CA 建 HttpsURLConnection，同一次连接里读 serverCertificates 校验
     * SPKI pin、IP SAN、有效期，再读响应码和 JSON；绝不重连到未固定的 reader。
     * 返回 (ok, reason)。生产只允许 RFC1918；allowLoopback 仅供 JVM 夹具测试显式传 true 时放行 127.0.0.1，默认 false。
     */
    fun verifyHealthOnce(ip: String, caPem: String, pin: String = SPKI_PIN, port: Int = BRIDGE_PORT, timeoutMs: Int = 2500, allowLoopback: Boolean = false): Pair<Boolean, String> {
        if (!isRfc1918(ip) && !(allowLoopback && ip == "127.0.0.1")) return Pair(false, "not_rfc1918")
        var conn: HttpsURLConnection? = null
        try {
            conn = java.net.URL("https://$ip:$port/voice/health").openConnection() as HttpsURLConnection
            conn.sslSocketFactory = pinnedSslFactory(caPem)
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            conn.requestMethod = "GET"
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            val code = conn.responseCode
            if (code != 200) return Pair(false, "http:$code")
            val cert = conn.serverCertificates.firstOrNull() as? X509Certificate ?: return Pair(false, "no_cert")
            if (spkiSha256(cert) != pin) return Pair(false, "pin")
            if (!certCoversIp(cert, ip)) return Pair(false, "san")
            cert.checkValidity()
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val obj = try { JSONObject(body) } catch (e: Throwable) { return Pair(false, "health_json") }
            if (!isXiaoyiHealth(obj)) return Pair(false, "health")
            return Pair(true, "ok")
        } catch (e: Throwable) {
            return Pair(false, "tls:" + (e.javaClass.simpleName))
        } finally {
            try { conn?.disconnect() } catch (e: Throwable) {}
        }
    }

    /** 固定地址只严格看 scheme/host/port：https + RFC1918 主机 + 精确 17891 端口，允许任意 path/query（/voice/... 业务请求）。 */
    fun isPinnedLanUrl(url: String): Boolean = try {
        val u = java.net.URI(url).parseServerAuthority()
        u.scheme == "https" && u.port == BRIDGE_PORT && isRfc1918(u.host) && Regex("(?i)^https://[^/?#@]+:17891($|[/?#])").containsMatchIn(url)
    } catch (_: Throwable) { false }

    /** 启动恢复：state.manualIp 有效则用之；否则 lastVerifiedIp 是 RFC1918 才恢复；都没有返回空串（调用方保持默认 .45）。 */
    fun startupAutoUrl(st: State): String {
        if (isRfc1918(st.manualIp)) return "https://" + st.manualIp + ":" + BRIDGE_PORT
        if (isRfc1918(st.lastVerifiedIp)) return "https://" + st.lastVerifiedIp + ":" + BRIDGE_PORT
        return ""
    }

    /** 自动发现状态机：手动地址优先，连续失败后才发现，自动切换不重发在途 requestId。 */
    class Controller(
        private val store: Store = InMemoryStore(),
        private val discover: (String) -> List<String> = { emptyList() },
        private val verify: (String) -> Boolean = { false },
        private val consecutiveFailures: Int = 2,
        private val knownIps: List<String> = KNOWN_IPS,
        private val bridgePort: Int = BRIDGE_PORT,
    ) {
        fun state(): State = store.read()

        fun onHealthResult(ok: Boolean, requestId: String? = null): DiscoverResult {
            val s = store.read()
            if (ok) { store.write(s.copy(consecutiveFailures = 0)); return DiscoverResult(emptyList(), emptyList(), false, s.manualIp.ifEmpty { s.savedIp.ifEmpty { s.lastVerifiedIp } }, "") }
            val failures = s.consecutiveFailures + 1
            store.write(s.copy(consecutiveFailures = failures))
            if (failures < consecutiveFailures) return DiscoverResult(emptyList(), emptyList(), false, s.manualIp.ifEmpty { s.savedIp.ifEmpty { s.lastVerifiedIp } }, "")
            val rid = requestId ?: "AbCdEfGh12345678_iJkLmN"
            val raw = discover(rid)
            val candidates = ArrayList<String>()
            for (packet in raw) {
                val parsed = parseResponse(packet, rid)
                if (parsed.ok && parsed.bridgePort == bridgePort) for (ip in parsed.ipAddresses) if (ip !in candidates) candidates.add(ip)
            }
            // 候选顺序：手动地址 -> 已保存/已知候选 -> UDP 发现结果；逐个 HTTPS 健康验证
            val list = orderedCandidates(s.manualIp, s.savedIp.ifEmpty { s.lastVerifiedIp }, knownIps, candidates.take(MAX_CANDIDATES))
            val allVerified = ArrayList<String>()
            for (ip in list) if (verify(ip) && ip !in allVerified) allVerified.add(ip)
            if (allVerified.isEmpty()) return DiscoverResult(candidates, emptyList(), false, s.manualIp.ifEmpty { s.savedIp.ifEmpty { s.lastVerifiedIp } }, "")
            // 手动地址仍排第一候选；手动地址验证失败而其他候选通过完整校验时允许替换（manualIp 同步为新地址，重启不回跳）。
            val current = s.manualIp.ifEmpty { s.savedIp.ifEmpty { s.lastVerifiedIp } }
            val nextIp = allVerified[0]
            val switched = nextIp != current
            if (switched) store.write(s.copy(manualIp = if (s.manualIp.isNotEmpty()) nextIp else "", savedIp = nextIp, lastVerifiedIp = nextIp, consecutiveFailures = 0))
            else store.write(s.copy(consecutiveFailures = 0))
            return DiscoverResult(candidates, allVerified, switched, nextIp, if (switched && s.manualIp.isNotEmpty()) nextIp else "")
        }

        fun setManual(ip: String): Boolean {
            if (!isRfc1918(ip)) return false
            val s = store.read()
            store.write(s.copy(manualIp = ip, savedIp = ip, lastVerifiedIp = ip, consecutiveFailures = 0))
            return true
        }

        fun clearManual() { store.write(store.read().copy(manualIp = "")) }

        /** 在途请求固定原 requestId/地址，切换不改变也不重发。 */
        fun sendRequest(requestId: String): SentRequest {
            val s = store.read()
            val addr = s.manualIp.ifEmpty { s.savedIp.ifEmpty { s.lastVerifiedIp } }
            return SentRequest(requestId, addr, false)
        }
    }

    data class State(
        val manualIp: String = "",
        val savedIp: String = "",
        val lastVerifiedIp: String = "",
        val consecutiveFailures: Int = 0,
    )

    data class ParsedResponse(val ok: Boolean, val bridgePort: Int?, val ipAddresses: List<String>, val reason: String, val raw: String = "")
    data class DiscoverResult(val discovered: List<String>, val verified: List<String>, val switched: Boolean, val nextIp: String, val manualOverride: String)
    data class SentRequest(val requestId: String, val address: String, val resent: Boolean)

    interface Store {
        fun read(): State
        fun write(s: State)
    }

    class InMemoryStore(initial: State = State()) : Store {
        private var data: State = initial
        override fun read(): State = data
        override fun write(s: State) { data = s }
    }

    /** 生产用持久化：桥地址保存在文件，重启后可读回最后验证成功的地址。 */
    class FileStore(private val file: File) : Store {
        override fun read(): State = try {
            if (!file.isFile) State() else {
                val o = JSONObject(file.readText())
                State(o.optString("manualIp", ""), o.optString("savedIp", ""), o.optString("lastVerifiedIp", ""), o.optInt("consecutiveFailures", 0))
            }
        } catch (e: Throwable) { State() }

        override fun write(s: State) {
            val o = JSONObject()
            o.put("manualIp", s.manualIp); o.put("savedIp", s.savedIp)
            o.put("lastVerifiedIp", s.lastVerifiedIp); o.put("consecutiveFailures", s.consecutiveFailures)
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.writeText(o.toString())
            if (file.exists()) file.delete()
            tmp.renameTo(file)
        }
    }

    fun randomRequestId(): String {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
        val rnd = java.security.SecureRandom()
        return buildString { repeat(24) { append(alphabet[rnd.nextInt(alphabet.length)]) } }
    }
}
