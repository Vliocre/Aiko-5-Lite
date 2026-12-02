import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class Api {
  final Uri base;
  final String token;
  Api(String server, String secret)
    : base = normalize(server),
      token = secret.trim() {
    if (token.isEmpty) throw const FormatException('Isi token owner.');
  }
  static Uri normalize(String server) {
    final url = Uri.tryParse(server.trim());
    if (url == null ||
        url.scheme != 'https' ||
        url.host.isEmpty ||
        url.userInfo.isNotEmpty ||
        url.hasQuery ||
        url.hasFragment) {
      throw const FormatException(
        'Gunakan URL HTTPS server, misalnya https://aiko.example.com.',
      );
    }
    final path = url.path.replaceAll(RegExp(r'/+$'), '');
    return url.replace(path: path.endsWith('/api') ? path : '$path/api');
  }

  static Future<Api?> load() async {
    final prefs = await SharedPreferences.getInstance();
    final url = prefs.getString('aiko_api_base_url');
    final token = prefs.getString('owner_token');
    return url == null || token == null ? null : Api(url, token);
  }

  Future<void> save() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('aiko_api_base_url', base.toString());
    await prefs.setString('owner_token', token);
  }

  Future<dynamic> call(
    String path, [
    String method = 'GET',
    Map<String, dynamic>? body,
  ]) async {
    final client = http.Client();
    try {
      final request = http.Request(method, Uri.parse('$base$path'))
        ..followRedirects = false
        ..headers.addAll({
          'Authorization': 'Bearer $token',
          'Content-Type': 'application/json',
        });
      if (body != null) request.body = jsonEncode(body);
      final response = await client
          .send(request)
          .then(http.Response.fromStream)
          .timeout(Duration(seconds: path == '/chat' ? 120 : 35));
      if (response.statusCode == 413) {
        throw const FormatException('Foto terlalu besar untuk server.');
      }
      final packet = jsonDecode(utf8.decode(response.bodyBytes));
      if (response.statusCode != 200 || packet['success'] != true) {
        throw FormatException(
          packet['error'] ?? 'Permintaan gagal (${response.statusCode}).',
        );
      }
      return packet['data'];
    } finally {
      client.close();
    }
  }

  Stream<Map<String, dynamic>> events() {
    final events = StreamController<Map<String, dynamic>>();
    final client = HttpClient()
      ..connectionTimeout = const Duration(seconds: 15);
    WebSocket? active;
    events.onListen = () async {
      try {
        final socket = await WebSocket.connect(
          base.replace(scheme: 'wss', path: '${base.path}/ws').toString(),
          headers: {'Authorization': 'Bearer $token'},
          customClient: client,
        );
        active = socket;
        if (!events.hasListener) {
          await socket.close();
          return;
        }
        socket.pingInterval = const Duration(seconds: 25);
        await for (final frame in socket) {
          events.add(jsonDecode(frame as String) as Map<String, dynamic>);
        }
      } catch (e, st) {
        if (events.hasListener) events.addError(e, st);
      } finally {
        client.close(force: true);
        await events.close();
      }
    };
    events.onCancel = () {
      client.close(force: true);
      active?.close();
    };
    return events.stream;
  }
}
