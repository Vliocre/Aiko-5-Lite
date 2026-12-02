import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import 'api.dart';
import 'common.dart';

class Chat extends StatefulWidget {
  final Api api;
  const Chat(this.api, {super.key});
  @override
  State<Chat> createState() => _ChatState();
}

class _ChatState extends State<Chat> {
  final input = TextEditingController();
  List<dynamic> history = [];
  String? image, error;
  bool busy = true;
  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    input.dispose();
    super.dispose();
  }

  Future<void> load() async {
    try {
      final next = await widget.api.call('/chat');
      if (mounted) {
        setState(() {
          history = next;
          error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> send() async {
    final message = input.text.trim();
    if (busy || (image == null && message.isEmpty)) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.api.call('/chat', 'POST', {
        'message': message,
        if (image != null) 'imageBase64': image,
      });
      if (!mounted) return;
      input.clear();
      image = null;
      await load();
    } catch (e) {
      if (mounted) {
        setState(() {
          error = errorText(e);
          busy = false;
        });
      }
    }
  }

  Future<void> pick(ImageSource source) async {
    try {
      final selected = await photo(source);
      if (mounted && selected != null) setState(() => image = selected);
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    }
  }

  Future<void> reset() async {
    if (!await confirm(context, 'Hapus riwayat chat ini?', 'Hapus') ||
        !mounted) {
      return;
    }
    setState(() => busy = true);
    try {
      await widget.api.call('/chat', 'DELETE');
      await load();
    } catch (e) {
      if (mounted) {
        setState(() {
          error = errorText(e);
          busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Column(
      children: [
        if (history.isNotEmpty)
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: busy ? null : reset,
              child: const Text('Reset riwayat'),
            ),
          ),
        Expanded(
          child: history.isEmpty
              ? Center(
                  child: Text(
                    busy ? 'Memuat chat...' : 'Mulai percakapan dengan Aiko.',
                  ),
                )
              : ListView.builder(
                  reverse: true,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount: history.length,
                  itemBuilder: (c, i) {
                    final m = history[history.length - i - 1];
                    final mine = m['role'] == 'user';
                    return Align(
                      alignment: mine
                          ? Alignment.centerRight
                          : Alignment.centerLeft,
                      child: Container(
                        constraints: BoxConstraints(
                          maxWidth: MediaQuery.sizeOf(c).width * .80,
                        ),
                        padding: const EdgeInsets.all(12),
                        margin: const EdgeInsets.only(bottom: 8),
                        decoration: BoxDecoration(
                          color: mine
                              ? colors.primaryContainer
                              : colors.surfaceContainerHigh,
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: SelectableText(
                          m['content'],
                          style: TextStyle(
                            color: mine
                                ? colors.onPrimaryContainer
                                : colors.onSurface,
                          ),
                        ),
                      ),
                    );
                  },
                ),
        ),
        if (error != null)
          ListTile(
            title: Text(error!),
            trailing: IconButton(
              tooltip: 'Muat riwayat',
              onPressed: busy ? null : load,
              icon: const Icon(Icons.refresh),
            ),
          ),
        if (busy) const LinearProgressIndicator(),
        if (image != null)
          ListTile(
            leading: Image.memory(base64Decode(image!), width: 48),
            title: const Text('Foto terlampir'),
            trailing: IconButton(
              tooltip: 'Lepas foto',
              onPressed: busy ? null : () => setState(() => image = null),
              icon: const Icon(Icons.close),
            ),
          ),
        Padding(
          padding: const EdgeInsets.all(8),
          child: Row(
            children: [
              PopupMenuButton<ImageSource>(
                tooltip: 'Lampirkan foto',
                enabled: !busy,
                onSelected: pick,
                itemBuilder: (_) => const [
                  PopupMenuItem(
                    value: ImageSource.camera,
                    child: Text('Kamera'),
                  ),
                  PopupMenuItem(
                    value: ImageSource.gallery,
                    child: Text('Galeri'),
                  ),
                ],
                icon: const Icon(Icons.add_photo_alternate_outlined),
              ),
              Expanded(
                child: TextField(
                  controller: input,
                  enabled: !busy,
                  minLines: 1,
                  maxLines: 4,
                  decoration: const InputDecoration(
                    hintText: 'Pesan untuk Aiko',
                  ),
                ),
              ),
              IconButton.filled(
                tooltip: 'Kirim pesan',
                onPressed: busy ? null : send,
                icon: const Icon(Icons.arrow_upward),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
