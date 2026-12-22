-- Aggregate before joining fees so a sale spanning multiple lots pays fees once.
WITH consumed AS (
  SELECT a.sale, sum(a.qty * r.price) AS cost,
         json_group_array(json_object(
           'id', r.id, 'date', r.date, 'qty', a.qty, 'price', r.price
         ) ORDER BY r.date, r.id) AS allocations
  FROM allocations a
  JOIN operations r ON r.id = a.receipt
  JOIN operations s ON s.id = a.sale
  WHERE s.date BETWEEN :start AND :end
  GROUP BY a.sale
), lines AS (
  SELECT o.*, f.commission, f.logistics, f.ads,
         CASE WHEN o.type = 'sale' THEN o.qty * o.price ELSE 0 END AS revenue,
         coalesce(c.cost, 0) AS cost,
         coalesce(f.commission + f.logistics + f.ads, 0) AS expenses,
         coalesce(c.allocations, '[]') AS allocations
  FROM operations o
  LEFT JOIN fees f ON f.sale = o.id
  LEFT JOIN consumed c ON c.sale = o.id
  WHERE o.date BETWEEN :start AND :end
)
SELECT *, revenue - cost - expenses AS profit
FROM lines ORDER BY date, type, id;
