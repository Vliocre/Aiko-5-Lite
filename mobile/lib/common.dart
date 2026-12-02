import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import 'api.dart';

typedef Data = Map<String, dynamic>;
String errorText(Object error) =>
    error.toString().replaceFirst('FormatException: ', '');
Future<String?> photo(ImageSource source) async {
  final file = await ImagePicker().pickImage(
    source: source,
    maxWidth: 1600,
    maxHeight: 1600,
    imageQuality: 85,
  );
  if (file == null) return null;
  if (await file.length() > 6000000) {
    throw const FormatException('Pilih foto di bawah 6 MB.');
  }
  return base64Encode(await file.readAsBytes());
}

Future<bool> confirm(BuildContext context, String title, String action) async =>
    await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c, false),
            child: const Text('Batal'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, true),
            child: Text(action),
          ),
        ],
      ),
    ) ??
    false;

class Panel extends StatefulWidget {
  final Api api;
  final List<String> paths;
  final Widget Function(
    BuildContext,
    List<dynamic>,
    Future<void> Function(Future<void> Function()),
  )
  render;
  final Stream<dynamic>? changes;
  const Panel(this.api, this.paths, this.render, {this.changes, super.key});
  @override
  State<Panel> createState() => _PanelState();
}

class _PanelState extends State<Panel> {
  List<dynamic>? data;
  String? error;
  bool busy = false;
  int generation = 0;
  StreamSubscription<dynamic>? subscription;
  @override
  void initState() {
    super.initState();
    refresh();
    subscription = widget.changes?.listen((_) => refresh());
  }

  @override
  void dispose() {
    subscription?.cancel();
    super.dispose();
  }

  Future<void> refresh() async {
    final id = ++generation;
    try {
      final next = await Future.wait(
        widget.paths.map((p) => widget.api.call(p)),
      );
      if (mounted && generation == id) {
        setState(() {
          data = next;
          error = null;
        });
      }
    } catch (e) {
      if (mounted && generation == id) setState(() => error = errorText(e));
    }
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      await action();
      if (mounted) await refresh();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(e))));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      if (busy) const LinearProgressIndicator(),
      if (error != null)
        ListTile(
          title: Text(error!),
          trailing: IconButton(
            tooltip: 'Coba lagi',
            icon: const Icon(Icons.refresh),
            onPressed: refresh,
          ),
        ),
      Expanded(
        child: data == null
            ? (error == null
                  ? const Center(child: CircularProgressIndicator())
                  : const SizedBox())
            : AbsorbPointer(
                absorbing: busy,
                child: RefreshIndicator(
                  onRefresh: refresh,
                  child: ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.all(20),
                    children: [widget.render(context, data!, run)],
                  ),
                ),
              ),
      ),
    ],
  );
}

class Heading extends StatelessWidget {
  final String title;
  const Heading(this.title, {super.key});
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 20, bottom: 8),
    child: Text(title, style: Theme.of(context).textTheme.titleLarge),
  );
}

Future<Map<String, String>?> fields(
  BuildContext context,
  String title,
  Map<String, String> labels, {
  Set<String> numeric = const {},
  Set<String> multiline = const {},
  Map<String, String> groups = const {},
}) async {
  final values = <String, String>{};
  final key = GlobalKey<FormState>();
  return showDialog<Map<String, String>>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(title),
      content: SingleChildScrollView(
        child: Form(
          key: key,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final entry in labels.entries)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 5),
                  child: TextFormField(
                    decoration: InputDecoration(labelText: entry.value),
                    maxLines: multiline.contains(entry.key) ? 3 : 1,
                    keyboardType: numeric.contains(entry.key)
                        ? TextInputType.number
                        : null,
                    onChanged: (v) => values[entry.key] = v.trim(),
                    validator: (v) {
                      if (v == null || v.trim().isEmpty) return 'Wajib diisi.';
                      if (numeric.contains(entry.key) &&
                          (int.tryParse(v) ?? -1) < 0) {
                        return 'Gunakan bilangan bulat positif.';
                      }
                      if (entry.key == 'links' &&
                          v.trim().split(RegExp(r'\s+')).any((v) {
                            final uri = Uri.tryParse(v);
                            return uri == null ||
                                uri.scheme != 'https' ||
                                uri.host.isEmpty;
                          })) {
                        return 'Masukkan link HTTPS, satu per baris.';
                      }
                      return null;
                    },
                  ),
                ),
              if (groups.isNotEmpty)
                DropdownButtonFormField<String>(
                  isExpanded: true,
                  initialValue: 'all',
                  decoration: const InputDecoration(labelText: 'Target grup'),
                  items: groups.entries
                      .map(
                        (e) => DropdownMenuItem(
                          value: e.key,
                          child: Text(e.value, overflow: TextOverflow.ellipsis),
                        ),
                      )
                      .toList(),
                  onChanged: (v) => values['groupId'] = v ?? 'all',
                ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(c),
          child: const Text('Batal'),
        ),
        FilledButton(
          onPressed: () {
            if (key.currentState!.validate()) Navigator.pop(c, values);
          },
          child: const Text('Simpan'),
        ),
      ],
    ),
  );
}
