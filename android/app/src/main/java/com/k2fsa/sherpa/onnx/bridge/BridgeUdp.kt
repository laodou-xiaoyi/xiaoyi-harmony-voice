package com.k2fsa.sherpa.onnx.bridge

import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.DatagramPacket
import java.net.DatagramSocket

/**
 * 门 3 安卓端 UDP 自动发现：约 2 秒监听，去重，最多保留少量候选。
 * 只接收严格协议回复，不做切换决策；被 cancel 后立即关闭 socket。
 */
object BridgeUdp {
    private const val PACKET_MAX = 512

    fun buildRequest(requestId: String): String =
        "{\"protocol\":\"${BridgeDiscovery.PROTOCOL}\",\"version\":1,\"type\":\"request\",\"service\":\"${BridgeDiscovery.SERVICE}\",\"requestId\":\"$requestId\"}"

    fun discover(requestId: String, port: Int = BridgeDiscovery.DISCOVERY_PORT, timeoutMs: Int = BridgeDiscovery.DISCOVERY_TIMEOUT_MS, cancel: (() -> Boolean)? = null): List<BridgeDiscovery.ParsedResponse> {
        val out = ArrayList<BridgeDiscovery.ParsedResponse>()
        val seen = HashSet<String>()
        var socket: DatagramSocket? = null
        try {
            socket = DatagramSocket()
            socket.broadcast = true
            socket.soTimeout = 200
            if (cancel != null && cancel()) return out
            val data = buildRequest(requestId).toByteArray(Charsets.UTF_8)
            for (target in broadcastAddresses()) {
                try {
                    val p = DatagramPacket(data, data.size, InetAddress.getByName(target), port)
                    socket.send(p)
                } catch (e: Throwable) { /* 单个网卡不可用不影响其他 */ }
            }
            val deadline = System.currentTimeMillis() + timeoutMs
            val buf = ByteArray(PACKET_MAX)
            while (System.currentTimeMillis() < deadline) {
                if (cancel != null && cancel()) break
                try {
                    val p = DatagramPacket(buf, buf.size)
                    socket.receive(p)
                    val raw = String(p.data, 0, p.length, Charsets.UTF_8)
                    val parsed = BridgeDiscovery.parseResponse(raw, requestId)
                    if (!parsed.ok) continue
                    val key = parsed.ipAddresses.joinToString(",")
                    if (seen.add(key)) out.add(parsed.copy(raw = raw))
                    if (out.size >= BridgeDiscovery.MAX_CANDIDATES) break
                } catch (e: SocketTimeoutException) {
                    // 继续等待直到总时限
                } catch (e: Throwable) {
                    break
                }
            }
        } catch (e: Throwable) {
            // 权限、网络切换等失败：安静返回已收集结果
        } finally {
            try { socket?.close() } catch (e: Throwable) {}
        }
        return out
    }

    /** 受限广播 + 当前所有活动 IPv4 网卡的子网广播地址（只用于私有网段）。 */
    private fun broadcastAddresses(): List<String> {
        val out = LinkedHashSet<String>()
        out.add("255.255.255.255")
        try {
            val e = NetworkInterface.getNetworkInterfaces()
            while (e != null && e.hasMoreElements()) {
                val ni = e.nextElement()
                if (!ni.isUp) continue
                for (ia in ni.interfaceAddresses) {
                    val addr = ia.broadcast
                    val ip = ia.address
                    if (addr != null && ip != null && ip.isSiteLocalAddress) {
                        val s = addr.hostAddress ?: continue
                        if (BridgeDiscovery.isRfc1918(s)) out.add(s)
                    }
                }
            }
        } catch (e: Throwable) {}
        return out.toList()
    }
}
