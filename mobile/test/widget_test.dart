import 'package:aiko_lite/api.dart';
import 'package:aiko_lite/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('URL menggunakan HTTPS dan satu prefiks API', () {
    expect(
      Api.normalize(' https://aiko.test/lite/ ').toString(),
      'https://aiko.test/lite/api',
    );
    expect(Api.normalize('https://aiko.test/api/').path, '/api');
    for (final invalid in [
      'http://aiko.test',
      'https://token@aiko.test',
      'https://aiko.test?token=test',
    ]) {
      expect(() => Api.normalize(invalid), throwsFormatException);
    }
  });
  testWidgets('Konfigurasi awal memvalidasi URL dan menyamarkan token', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const AikoLite());
    await tester.pumpAndSettle();
    expect(find.text('Hubungkan server'), findsOneWidget);
    expect(
      tester.widget<TextField>(find.byType(TextField).last).obscureText,
      isTrue,
    );
    await tester.tap(find.text('Hubungkan dan simpan'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Gunakan URL HTTPS'), findsOneWidget);
  });
  test('Pengaturan dipulihkan dari SharedPreferences', () async {
    SharedPreferences.setMockInitialValues({});
    await Api('https://lite.test', 'owner-test').save();
    final api = await Api.load();
    expect(api!.base.path, '/api');
    expect(api.token, 'owner-test');
  });
}
