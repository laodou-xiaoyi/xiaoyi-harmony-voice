package com.k2fsa.sherpa.onnx.bridge

import java.io.File
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext

/**
 * 门 3 安卓端离线 JVM 测试入口（不依赖 JUnit/Android runtime）。
 * 编译：kotlinc BridgeDiscovery.kt BridgeUdp.kt BridgeDiscoveryTest.kt -> kotlin BridgeDiscoveryTest
 * 运行：仓库根执行 android\run-bridge-tests.cmd（自动生成/复用 openssl 夹具、编译并运行全部用例）。
 * 夹具目录通过 -DXIAOYI_TEST_FIXTURE=<dir> 传入；未注入时跳过证书类断言。
 */
object BridgeDiscoveryTest {
    private var passed = 0
    private var failed = 0

    private fun check(name: String, cond: Boolean, detail: String = "") {
        if (cond) { passed++; println("ok  $name") } else { failed++; println("FAIL $name ${detail}") }
    }

    private const val RID = "AbCdEfGh12345678_iJkLmN"
    private fun reply(ips: List<String>, o: Map<String, Any?> = emptyMap()): String {
        val m = linkedMapOf<String, Any?>(
            "protocol" to BridgeDiscovery.PROTOCOL, "version" to 1, "type" to "response",
            "service" to BridgeDiscovery.SERVICE, "requestId" to RID, "bridgePort" to 17891, "addresses" to ips,
        )
        m.putAll(o)
        // 覆盖已有键（如 protocol/requestId/bridgePort）而不是追加重复键
        val sb = StringBuilder("{")
        for ((k, v) in m) {
            if (sb.length > 1) sb.append(",")
            sb.append("\"").append(k).append("\":").append(encode(v))
        }
        return sb.append("}").toString()
    }
    private fun encode(v: Any?): String = when (v) {
        null -> "null"
        is String -> "\"" + v.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
        is Number, is Boolean -> v.toString()
        is List<*> -> v.joinToString(",", "[", "]") { encode(it) }
        else -> "\"$v\""
    }

    @JvmStatic fun main(args: Array<String>) {
        testParse()
        testHealth()
        testController()
        testPersistence()
        testStartupRestore()
        testPinnedUrl()
        testBase64()
        testRealTlsFixture()
        println("SUMMARY passed=$passed failed=$failed")
        if (failed > 0) kotlin.system.exitProcess(1)
    }

    private fun testParse() {
        val ok = BridgeDiscovery.parseResponse(reply(listOf("192.168.1.82", "192.168.1.45")), RID)
        check("parse: valid reply", ok.ok && ok.bridgePort == 17891 && ok.ipAddresses == listOf("192.168.1.45", "192.168.1.82"), ok.toString())
        check("parse: bad json", !BridgeDiscovery.parseResponse("not-json", RID).ok)
        check("parse: wrong protocol", !BridgeDiscovery.parseResponse(reply(listOf("192.168.1.82"), mapOf("protocol" to "other")), RID).ok)
        check("parse: wrong requestId", !BridgeDiscovery.parseResponse(reply(listOf("192.168.1.82"), mapOf("requestId" to "WrongRequestId12345")), RID).ok)
        check("parse: extra field", !BridgeDiscovery.parseResponse(reply(listOf("192.168.1.82"), mapOf("extra" to "token")), RID).ok)
        check("parse: wrong port", !BridgeDiscovery.parseResponse(reply(listOf("192.168.1.82"), mapOf("bridgePort" to 9999)), RID).ok)
        check("parse: too many", !BridgeDiscovery.parseResponse(reply((1..9).map { "192.168.1.$it" }), RID).ok)
        check("parse: non-rfc1918 filtered", BridgeDiscovery.parseResponse(reply(listOf("8.8.8.8", "192.168.1.82")), RID).ipAddresses == listOf("192.168.1.82"))
        check("order: manual first", BridgeDiscovery.orderedCandidates("192.168.1.45", "192.168.31.64", listOf("192.168.1.82"), listOf("10.0.0.5")) == listOf("192.168.1.45", "192.168.31.64", "192.168.1.82", "10.0.0.5"))
        check("rfc1918", BridgeDiscovery.isRfc1918("192.168.1.82") && BridgeDiscovery.isRfc1918("10.1.2.3") && BridgeDiscovery.isRfc1918("172.16.0.5") && !BridgeDiscovery.isRfc1918("8.8.8.8") && !BridgeDiscovery.isRfc1918("127.0.0.1"))
        check("verify: non-rfc1918 rejected without network", BridgeDiscovery.verifyHealthOnce("8.8.8.8", "x") == Pair(false, "not_rfc1918"))
        // 伪造回复：字段数多一个 token
        val forged = reply(listOf("192.168.1.82"), mapOf("token" to "secret"))
        check("parse: forged with token rejected", !BridgeDiscovery.parseResponse(forged, RID).ok)
    }

    private fun testHealth() {
        val good = org.json.JSONObject("{\"ok\":true,\"standalone\":true,\"version\":\"0.6.1\",\"profiles\":7,\"metrics\":{}}")
        check("health: real bridge", BridgeDiscovery.isXiaoyiHealth(good))
        check("health: not xiaoyi", !BridgeDiscovery.isXiaoyiHealth(org.json.JSONObject("{\"ok\":true,\"standalone\":true,\"version\":\"x\",\"profiles\":7}")))
        check("health: wrong profiles", !BridgeDiscovery.isXiaoyiHealth(org.json.JSONObject("{\"ok\":true,\"standalone\":true,\"version\":\"0.6.1\",\"profiles\":3,\"metrics\":{}}")))
        check("health: ok false", !BridgeDiscovery.isXiaoyiHealth(org.json.JSONObject("{\"ok\":false,\"standalone\":true,\"version\":\"0.6.1\",\"profiles\":7,\"metrics\":{}}")))
        check("health: missing version", !BridgeDiscovery.isXiaoyiHealth(org.json.JSONObject("{\"ok\":true,\"standalone\":true,\"version\":\"\",\"profiles\":7,\"metrics\":{}}")))
    }

    private fun testController() {
        // 当前地址 192.168.1.45 失效；UDP 发现两个候选 .82 与 .31.64，只有 .82 通过 TLS/健康检查
        val c = BridgeDiscovery.Controller(store = BridgeDiscovery.InMemoryStore(BridgeDiscovery.State(savedIp = "192.168.1.45")), discover = { listOf(reply(listOf("192.168.1.82", "192.168.31.64")), "forged") }, verify = { it == "192.168.1.82" }, consecutiveFailures = 2)
        var r = c.onHealthResult(false, RID)
        check("switch: first failure no discovery", !r.switched && r.discovered.isEmpty())
        r = c.onHealthResult(false, RID)
        check("switch: only verified kept", r.verified == listOf("192.168.1.82") && r.switched && r.nextIp == "192.168.1.82", r.toString())
        check("switch: forged candidate rejected", !r.verified.contains("192.168.31.64"))
        // 手动地址不被自动发现覆盖
        val c2 = BridgeDiscovery.Controller(store = BridgeDiscovery.InMemoryStore(BridgeDiscovery.State(savedIp = "192.168.1.45", manualIp = "192.168.1.45")), discover = { listOf(reply(listOf("192.168.1.82"))) }, verify = { true }, consecutiveFailures = 1)
        val r2 = c2.onHealthResult(false, RID)
        check("manual: not overwritten", r2.verified.contains("192.168.1.45") && r2.nextIp == "192.168.1.45" && !r2.switched)
        // 在途请求不重发，requestId 不变
        val c3 = BridgeDiscovery.Controller(store = BridgeDiscovery.InMemoryStore(BridgeDiscovery.State(savedIp = "192.168.1.45")), discover = { listOf(reply(listOf("192.168.1.82"))) }, verify = { true }, consecutiveFailures = 1)
        val before = c3.sendRequest("req-1")
        c3.onHealthResult(false, RID)
        val after = c3.sendRequest("req-1")
        check("inflight: same requestId, no resend", before.requestId == after.requestId && !after.resent)
        // 健康时不广播
        val c4 = BridgeDiscovery.Controller(discover = { throw IllegalStateException("should not discover") }, verify = { true })
        val r4 = c4.onHealthResult(true)
        check("healthy: no discovery", r4.discovered.isEmpty() && !r4.switched)
        // 手动地址验证失败且没有候选通过完整校验：保持手动地址
        val c5 = BridgeDiscovery.Controller(store = BridgeDiscovery.InMemoryStore(BridgeDiscovery.State(savedIp = "192.168.1.45", manualIp = "192.168.1.45")), discover = { listOf(reply(listOf("192.168.1.82"))) }, verify = { false }, consecutiveFailures = 1)
        c5.onHealthResult(false, RID)
        check("manual: survives when nothing verifies", c5.state().manualIp == "192.168.1.45" && c5.sendRequest("req-2").address == "192.168.1.45")
        // 手动地址失败、新候选通过完整校验：允许替换并同步 manualIp（重启不回跳）
        val c6 = BridgeDiscovery.Controller(store = BridgeDiscovery.InMemoryStore(BridgeDiscovery.State(savedIp = "192.168.1.45", manualIp = "192.168.1.45")), discover = { listOf(reply(listOf("192.168.1.82"))) }, verify = { it == "192.168.1.82" }, consecutiveFailures = 1)
        val r6 = c6.onHealthResult(false, RID)
        check("manual: verified new ip replaces manual", r6.switched && r6.nextIp == "192.168.1.82" && r6.manualOverride == "192.168.1.82" && c6.state().manualIp == "192.168.1.82" && c6.state().lastVerifiedIp == "192.168.1.82")
    }

    private fun testPersistence() {
        val dir = File(System.getProperty("java.io.tmpdir"), "xiaoyi-android-test-" + System.nanoTime())
        dir.mkdirs()
        try {
            val stateFile = File(dir, "bridge-state.json")
            val c = BridgeDiscovery.Controller(store = BridgeDiscovery.FileStore(stateFile), discover = { listOf(reply(listOf("192.168.1.82"))) }, verify = { it == "192.168.1.82" }, consecutiveFailures = 1)
            val r = c.onHealthResult(false, RID)
            check("persist: switched to verified new ip", r.switched && r.nextIp == "192.168.1.82", r.toString())
            // 模拟应用退出后重新打开：新控制器读取最后验证成功的地址
            val reopened = BridgeDiscovery.Controller(store = BridgeDiscovery.FileStore(stateFile))
            check("persist: last verified survives restart", reopened.state().lastVerifiedIp == "192.168.1.82" && reopened.state().savedIp == "192.168.1.82", reopened.state().toString())
        } finally {
            dir.deleteRecursively()
        }
    }

    /** 终审 2：无 bridge.txt 时从 xiaoyi-bridge-state.json 恢复最后验证成功的 .82；manualIp 有效时优先。 */
    private fun testStartupRestore() {
        val st = BridgeDiscovery.State(manualIp = "", savedIp = "192.168.1.82", lastVerifiedIp = "192.168.1.82")
        check("startup: lastVerifiedIp .82 restored", BridgeDiscovery.startupAutoUrl(st) == "https://192.168.1.82:17891", BridgeDiscovery.startupAutoUrl(st))
        val manual = BridgeDiscovery.State(manualIp = "192.168.1.45", lastVerifiedIp = "192.168.1.82")
        check("startup: manualIp has priority", BridgeDiscovery.startupAutoUrl(manual) == "https://192.168.1.45:17891", BridgeDiscovery.startupAutoUrl(manual))
        check("startup: no state -> empty (caller keeps default .45)", BridgeDiscovery.startupAutoUrl(BridgeDiscovery.State()) == "")
        check("startup: public lastVerifiedIp ignored", BridgeDiscovery.startupAutoUrl(BridgeDiscovery.State(lastVerifiedIp = "8.8.8.8")) == "")
        val dir = File(System.getProperty("java.io.tmpdir"), "xiaoyi-android-start-" + System.nanoTime())
        dir.mkdirs()
        try {
            val sf = File(dir, "xiaoyi-bridge-state.json")
            BridgeDiscovery.FileStore(sf).write(st)
            check("startup: restored from file store", BridgeDiscovery.startupAutoUrl(BridgeDiscovery.FileStore(sf).read()) == "https://192.168.1.82:17891")
        } finally { dir.deleteRecursively() }
    }

    /** 追加审查 A：固定地址只看 https + RFC1918 主机 + 精确端口 17891，允许任意 path/query；端口/主机/协议伪装一律拒绝。 */
    private fun testPinnedUrl() {
        val good = listOf(
            "https://192.168.1.82:17891",
            "https://192.168.1.82:17891/voice/dictate",
            "https://192.168.1.82:17891/voice/health",
            "https://192.168.1.82:17891/voice/dictate/reply?requestId=AbCdEfGh12345678_iJkLmN",
            "https://192.168.31.64:17891/voice/file?requestId=x&filename=a%20b&prompt=c",
            "https://10.0.0.9:17891/voice/health",
            "https://172.16.5.7:17891/voice/dictate?x=1",
        )
        for (u in good) check("pinned-url ok: $u", BridgeDiscovery.isPinnedLanUrl(u), u)
        val bad = listOf(
            "https://192.168.1.82:17892/voice/dictate",
            "https://192.168.1.82:17890/voice/health",
            "https://192.168.1.82/voice/health",
            "http://192.168.1.82:17891/voice/health",
            "https://8.8.8.8:17891/voice/health",
            "https://192.168.1.82.evil.com:17891/voice/health",
            "https://evil.com/192.168.1.82:17891/voice/health",
            "https://192.168.1.82:17891@evil.com/voice/health",
            "https://192.168.1.82:178910/voice/health",
            "https://192.168.1.82.evil.com:17891",
            "https://x192.168.1.82:17891/voice/health",
            "https://192.168.01.82:17891/voice/health",
            "https://192.168.1.82:17891x/voice/health",
            "https://192.168.1.82:017891/voice/health",
        )
        for (u in bad) check("pinned-url reject: $u", !BridgeDiscovery.isPinnedLanUrl(u), u)
    }

    /** 终审 3：纯 Kotlin RFC4648 Base64 与 JDK 标准编码一致（离线测试环境可用 JDK 编码器作对照）。 */
    private fun testBase64() {
        val enc = { s: String -> java.util.Base64.getEncoder().encodeToString(s.toByteArray(Charsets.UTF_8)) }
        check("base64: empty", BridgeDiscovery.base64Encode(ByteArray(0)) == "")
        check("base64: 1/2/3-byte padding", BridgeDiscovery.base64Encode("f".toByteArray()) == "Zg==" && BridgeDiscovery.base64Encode("fo".toByteArray()) == "Zm8=" && BridgeDiscovery.base64Encode("foo".toByteArray()) == "Zm9v")
        check("base64: rfc4648 vectors", BridgeDiscovery.base64Encode("foobar".toByteArray()) == "Zm9vYmFy" && BridgeDiscovery.base64Encode("subjects?_d".toByteArray()) == enc("subjects?_d"))
        val maybe = ByteArray(32) { (it * 37 + 11).toByte() }
        check("base64: 32-byte digest matches JDK", BridgeDiscovery.base64Encode(maybe) == java.util.Base64.getEncoder().encodeToString(maybe))
        check("base64: standard alphabet +", BridgeDiscovery.base64Encode(byteArrayOf(0xFB.toByte(), 0xFF.toByte(), 0xFE.toByte())) == "+//+")
    }

    /**
     * 真实 TLS 夹具：本地 127.0.0.1 上起 TLS 服务器，用 openssl 生成的 CA/叶证书（SAN 含 127.0.0.1）。
     * 验证 verifyHealthOnce 的“同一连接”语义：证书链、IP SAN、SPKI pin、health JSON 全部在单次 HttpsURLConnection 中完成。
     */
    private fun testRealTlsFixture() {
        val fixtureDir = System.getProperty("XIAOYI_TEST_FIXTURE") ?: return
        val dir = File(fixtureDir)
        val caPem = File(dir, "ca.pem").readText()
        val cf = CertificateFactory.getInstance("X.509")
        val leaf = cf.generateCertificate(File(dir, "leaf.pem").inputStream()) as X509Certificate
        val pin = File(dir, "pin.txt").readText().trim()
        check("cert: pin matches fixture pin", BridgeDiscovery.spkiSha256(leaf) == pin)
        check("cert: SAN covers an IP", BridgeDiscovery.certCoversAnIp(leaf))
        // 每个测试用独立本地端口：端口由测试进程传给 verifyHealthOnce（生产固定 17891）
        val wanted = listOf("good", "badpin", "badca", "health", "nosan")
        val ports = LinkedHashMap<String, Int>()
        val servers = ArrayList<java.net.ServerSocket>()
        val threads = ArrayList<Thread>()
        for (kind in wanted) {
            val srv = try {
                val ks = KeyStore.getInstance("PKCS12")
                val p12 = if (kind == "nosan") "server-nosan.p12" else "server.p12"
                File(dir, p12).inputStream().use { ks.load(it, "changeit".toCharArray()) }
                val kmf = javax.net.ssl.KeyManagerFactory.getInstance(javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm())
                kmf.init(ks, "changeit".toCharArray())
                val ctx = SSLContext.getInstance("TLS")
                ctx.init(kmf.keyManagers, null, null)
                ctx.serverSocketFactory.createServerSocket(0, 20, java.net.InetAddress.getByName("127.0.0.1")) as javax.net.ssl.SSLServerSocket
            } catch (e: Throwable) { null }
            if (srv == null) continue
            ports[kind] = srv.localPort
            servers.add(srv)
            val body = when (kind) {
                "health" -> "{\"ok\":true,\"standalone\":true,\"version\":\"0.6.1\",\"profiles\":3,\"metrics\":{}}"
                else -> "{\"ok\":true,\"standalone\":true,\"version\":\"0.6.1\",\"profiles\":7,\"metrics\":{}}"
            }
            val t = Thread {
                while (!srv.isClosed) {
                    try {
                        val s = srv.accept()
                        val reader = s.inputStream.bufferedReader()
                        var line = reader.readLine()
                        while (line != null && line.isNotEmpty()) line = reader.readLine()
                        val bytes = body.toByteArray()
                        s.outputStream.write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + bytes.size + "\r\nConnection: close\r\n\r\n" + body).toByteArray())
                        s.outputStream.flush()
                        s.close()
                    } catch (e: Throwable) { break }
                }
            }
            t.isDaemon = true
            t.start()
            threads.add(t)
        }
        try {
            val shared = ports["good"] ?: -1
            if (shared > 0 && ports.containsKey("badpin") && ports.containsKey("badca") && ports.containsKey("health")) {
                // 1) 正例：同一连接里 CA 信任根 + IP SAN + SPKI pin + health 全部通过
                val ok = BridgeDiscovery.verifyHealthOnce("127.0.0.1", caPem, pin, shared, 3000, allowLoopback = true)
                check("tls: same-connection CA+SAN+SPKI+health ok", ok.first, ok.second)
                // 2) 错误 pin：同一连接里拒绝
                val badPin = BridgeDiscovery.verifyHealthOnce("127.0.0.1", caPem, "AAAA", ports["badpin"]!!, 3000, allowLoopback = true)
                check("tls: wrong SPKI pin rejected", !badPin.first && badPin.second == "pin", badPin.toString())
                // 3) 错误 CA：握手阶段即失败，不进入 HTTP
                val otherCa = File(dir, "other-ca.pem")
                val badCa = if (otherCa.isFile) BridgeDiscovery.verifyHealthOnce("127.0.0.1", otherCa.readText(), pin, ports["badca"]!!, 3000, allowLoopback = true)
                else BridgeDiscovery.verifyHealthOnce("127.0.0.1", caPem.replace("A", "B"), pin, ports["badca"]!!, 3000, allowLoopback = true)
                check("tls: wrong CA rejected at handshake", !badCa.first && badCa.second.startsWith("tls:"), badCa.toString())
                // 4) health 内容不是小逸（profiles=3）被拒绝
                val badHealth = BridgeDiscovery.verifyHealthOnce("127.0.0.1", caPem, pin, ports["health"]!!, 3000, allowLoopback = true)
                check("tls: non-xiaoyi health rejected", !badHealth.first && badHealth.second == "health", badHealth.toString())
                // 5) 证书只含 DNS SAN、不含 IP SAN：同一连接被拒绝（JSSE 先做端点身份校验会在握手阶段抛错；若放行则由 certCoversIp 报 san）
                if (ports.containsKey("nosan")) {
                    val badSan = BridgeDiscovery.verifyHealthOnce("127.0.0.1", caPem, pin, ports["nosan"]!!, 3000, allowLoopback = true)
                    check("tls: missing IP SAN rejected", !badSan.first && (badSan.second == "san" || badSan.second.startsWith("tls:")), badSan.toString())
                }
            } else {
                println("skip tls fixture: cannot bind local ports")
            }
            check("tls: public ip rejected", BridgeDiscovery.verifyHealthOnce("8.8.8.8", caPem, pin, 17891, 100).second == "not_rfc1918")
            check("tls: loopback rejected unless allowLoopback=true", BridgeDiscovery.verifyHealthOnce("127.0.0.1", caPem, pin, shared, 100).second == "not_rfc1918")
        } finally {
            for (s in servers) try { s.close() } catch (e: Throwable) {}
        }
    }

    private fun BridgeDiscovery.certCoversAnIp(c: X509Certificate): Boolean {
        val sans = c.subjectAlternativeNames ?: return false
        for (entry in sans) if (entry.size >= 2 && entry[0] == 7 && Regex("^\\d+\\.\\d+\\.\\d+\\.\\d+$").matches(entry[1].toString())) return true
        return false
    }

}
