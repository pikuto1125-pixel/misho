-- 購入時の商品名と金額（税込）の控え。領収書と商品別の売上が、後からの改名・値上げに影響されないようにする。
-- 追加のみ。これより前の注文は NULL のままで、表示時に設定の値で補う。
ALTER TABLE order_items ADD COLUMN product_name TEXT;
ALTER TABLE order_items ADD COLUMN amount INTEGER;
